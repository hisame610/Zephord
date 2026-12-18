use axum::{
    extract::{Query, State},
    Json,
};
use serde::Deserialize;
use serde_json::Value;
use std::time::{Duration, Instant};

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    state::{AppState, CachedGifResult, GifItem, GifSearchResponse},
};

const GIF_CACHE_TTL: Duration = Duration::from_secs(600);
const GIF_CACHE_MAX_ENTRIES: usize = 200;
const GIF_LIMIT: &str = "24";

#[derive(Debug, Deserialize)]
pub struct GifSearchQuery {
    pub q: Option<String>,
}

fn get_cached_gif(state: &AppState, key: &str) -> Option<GifSearchResponse> {
    let now = Instant::now();
    if let Some(entry) = state.gif_cache.get(key) {
        if entry.expires_at > now {
            return Some(entry.payload.clone());
        }
    }
    state.gif_cache.remove(key);
    None
}

fn insert_cached_gif(state: &AppState, key: String, payload: GifSearchResponse) {
    let now = Instant::now();
    if state.gif_cache.len() >= GIF_CACHE_MAX_ENTRIES {
        state.gif_cache.retain(|_, v| v.expires_at > now);
        if state.gif_cache.len() >= GIF_CACHE_MAX_ENTRIES {
            let remove_keys: Vec<String> = state
                .gif_cache
                .iter()
                .take(state.gif_cache.len() / 2 + 1)
                .map(|entry| entry.key().clone())
                .collect();
            for k in remove_keys {
                state.gif_cache.remove(&k);
            }
        }
    }

    state.gif_cache.insert(
        key,
        CachedGifResult {
            payload,
            expires_at: now + GIF_CACHE_TTL,
        },
    );
}

fn parse_u32_val(val: Option<&Value>) -> u32 {
    match val {
        Some(Value::Number(n)) => n.as_u64().unwrap_or(0) as u32,
        Some(Value::String(s)) => s.trim().parse::<u32>().unwrap_or(0),
        _ => 0,
    }
}

fn extract_klipy_media(file_obj: Option<&Value>, sizes: &[&str]) -> Option<(String, u32, u32)> {
    let file = file_obj?;
    for size in sizes {
        if let Some(size_obj) = file.get(*size) {
            for fmt in ["gif", "webp", "mp4"] {
                if let Some(fmt_obj) = size_obj.get(fmt) {
                    if let Some(url) = fmt_obj.get("url").and_then(|v| v.as_str()) {
                        if !url.is_empty() {
                            let width = parse_u32_val(fmt_obj.get("width"));
                            let height = parse_u32_val(fmt_obj.get("height"));
                            return Some((url.to_string(), width, height));
                        }
                    }
                }
            }
        }
    }
    None
}

fn parse_klipy_items(body: &Value) -> Vec<GifItem> {
    let arr = body
        .get("data")
        .and_then(|d| d.get("data").and_then(|inner| inner.as_array()))
        .or_else(|| body.get("data").and_then(|d| d.as_array()));

    let Some(items) = arr else {
        return Vec::new();
    };

    items
        .iter()
        .filter_map(|item| {
            let id = match item.get("id") {
                Some(Value::String(s)) if !s.is_empty() => s.clone(),
                Some(Value::Number(n)) => n.to_string(),
                _ => item
                    .get("slug")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
            };
            if id.is_empty() {
                return None;
            }

            let title = item
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("GIF")
                .to_string();

            let file_obj = item.get("file");
            let full = extract_klipy_media(file_obj, &["hd", "md", "sm", "xs"]);
            let preview = extract_klipy_media(file_obj, &["sm", "xs", "md", "hd"]);

            let (url, w, h) = full?;
            let (preview_url, pw, ph) = preview.unwrap_or_else(|| (url.clone(), w, h));

            Some(GifItem {
                id,
                title,
                preview_url,
                url,
                width: if w > 0 { w } else { pw },
                height: if h > 0 { h } else { ph },
            })
        })
        .collect()
}

fn extract_giphy_image(images: Option<&Value>, keys: &[&str]) -> Option<(String, u32, u32)> {
    let imgs = images?;
    for key in keys {
        if let Some(obj) = imgs.get(*key) {
            if let Some(url) = obj.get("url").and_then(|v| v.as_str()) {
                if !url.is_empty() {
                    let width = parse_u32_val(obj.get("width"));
                    let height = parse_u32_val(obj.get("height"));
                    return Some((url.to_string(), width, height));
                }
            }
        }
    }
    None
}

fn parse_giphy_items(body: &Value) -> Vec<GifItem> {
    let Some(items) = body.get("data").and_then(|d| d.as_array()) else {
        return Vec::new();
    };

    items
        .iter()
        .filter_map(|item| {
            let id = item.get("id").and_then(|v| v.as_str())?.to_string();
            if id.is_empty() {
                return None;
            }
            let title = item
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("GIF")
                .to_string();

            let images = item.get("images");
            let full = extract_giphy_image(images, &["original", "downsized", "fixed_height"]);
            let preview = extract_giphy_image(
                images,
                &["fixed_width_small", "fixed_width", "preview_gif", "original"],
            );

            let (url, w, h) = full?;
            let (preview_url, pw, ph) = preview.unwrap_or_else(|| (url.clone(), w, h));

            Some(GifItem {
                id,
                title,
                preview_url,
                url,
                width: if w > 0 { w } else { pw },
                height: if h > 0 { h } else { ph },
            })
        })
        .collect()
}

async fn fetch_gifs(
    state: &AppState,
    user_id: uuid::Uuid,
    query: Option<&str>,
) -> AppResult<GifSearchResponse> {
    let normalized_query = query.map(|q| q.trim()).filter(|q| !q.is_empty());

    if let Some(klipy_key) = state.config.klipy_api_key.as_deref() {
        let cache_key = match normalized_query {
            Some(q) => format!("klipy:search:{}", q.to_lowercase()),
            None => "klipy:trending".to_string(),
        };

        if let Some(cached) = get_cached_gif(state, &cache_key) {
            return Ok(cached);
        }

        let endpoint = if normalized_query.is_some() {
            format!("https://api.klipy.com/api/v1/{klipy_key}/gifs/search")
        } else {
            format!("https://api.klipy.com/api/v1/{klipy_key}/gifs/trending")
        };

        let customer_id = user_id.to_string();
        let mut req = state
            .http_client
            .get(&endpoint)
            .query(&[("per_page", GIF_LIMIT), ("customer_id", customer_id.as_str())]);
        if let Some(q) = normalized_query {
            req = req.query(&[("q", q)]);
        }

        let resp = req.send().await.map_err(|err| {
            tracing::error!(error = %err, "Failed to call KLIPY API");
            AppError::BadGateway("Không thể kết nối tới dịch vụ tìm kiếm GIF.".to_string())
        })?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            tracing::error!(status = %status, body = %text, "KLIPY API error");
            return Err(AppError::BadGateway(
                "Dịch vụ tìm kiếm GIF tạm thời không phản hồi.".to_string(),
            ));
        }

        let body: Value = resp.json().await.map_err(|err| {
            tracing::error!(error = %err, "Failed to parse KLIPY JSON");
            AppError::BadGateway("Dữ liệu GIF trả về không hợp lệ.".to_string())
        })?;

        let result = GifSearchResponse {
            configured: true,
            provider: "klipy".to_string(),
            items: parse_klipy_items(&body),
        };
        insert_cached_gif(state, cache_key, result.clone());
        return Ok(result);
    }

    if let Some(giphy_key) = state.config.giphy_api_key.as_deref() {
        let cache_key = match normalized_query {
            Some(q) => format!("giphy:search:{}", q.to_lowercase()),
            None => "giphy:trending".to_string(),
        };

        if let Some(cached) = get_cached_gif(state, &cache_key) {
            return Ok(cached);
        }

        let endpoint = if normalized_query.is_some() {
            "https://api.giphy.com/v1/gifs/search"
        } else {
            "https://api.giphy.com/v1/gifs/trending"
        };

        let mut req = state.http_client.get(endpoint).query(&[
            ("api_key", giphy_key),
            ("limit", GIF_LIMIT),
            ("rating", "pg-13"),
        ]);
        if let Some(q) = normalized_query {
            req = req.query(&[("q", q)]);
        }

        let resp = req.send().await.map_err(|err| {
            tracing::error!(error = %err, "Failed to call GIPHY API");
            AppError::BadGateway("Không thể kết nối tới dịch vụ tìm kiếm GIF.".to_string())
        })?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            tracing::error!(status = %status, body = %text, "GIPHY API error");
            return Err(AppError::BadGateway(
                "Dịch vụ tìm kiếm GIF tạm thời không phản hồi.".to_string(),
            ));
        }

        let body: Value = resp.json().await.map_err(|err| {
            tracing::error!(error = %err, "Failed to parse GIPHY JSON");
            AppError::BadGateway("Dữ liệu GIF trả về không hợp lệ.".to_string())
        })?;

        let result = GifSearchResponse {
            configured: true,
            provider: "giphy".to_string(),
            items: parse_giphy_items(&body),
        };
        insert_cached_gif(state, cache_key, result.clone());
        return Ok(result);
    }

    Ok(GifSearchResponse {
        configured: false,
        provider: "none".to_string(),
        items: Vec::new(),
    })
}

pub async fn trending_gifs(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<GifSearchResponse>> {
    let result = fetch_gifs(&state, auth_user.user_id, None).await?;
    Ok(Json(result))
}

pub async fn search_gifs(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Query(query): Query<GifSearchQuery>,
) -> AppResult<Json<GifSearchResponse>> {
    let q = query.q.as_deref().map(str::trim).unwrap_or("");
    let result = if q.is_empty() {
        fetch_gifs(&state, auth_user.user_id, None).await?
    } else {
        fetch_gifs(&state, auth_user.user_id, Some(q)).await?
    };
    Ok(Json(result))
}
