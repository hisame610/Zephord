use axum::{
    extract::{Query, State},
    http::header,
    Json,
};
use serde::Deserialize;
use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    time::{Duration, Instant},
};

use crate::{
    auth::extractor::AuthUser,
    error::{AppError, AppResult},
    state::{AppState, CachedLinkPreview, LinkPreviewResponse},
};

const MAX_URL_LEN: usize = 1024;
const MAX_HTML_BYTES: usize = 512 * 1024;
const MAX_REDIRECTS: usize = 3;
const CACHE_MAX_ENTRIES: usize = 500;
const CACHE_TTL: Duration = Duration::from_secs(3600);
const TITLE_MAX_CHARS: usize = 140;
const DESCRIPTION_MAX_CHARS: usize = 240;
const LINK_PREVIEW_RATE_MAX_PER_MIN: u32 = 30;
const LINK_PREVIEW_RATE_WINDOW: Duration = Duration::from_secs(60);

#[derive(Debug, Deserialize)]
pub struct LinkPreviewQuery {
    pub url: Option<String>,
}

pub async fn get_link_preview(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Query(query): Query<LinkPreviewQuery>,
) -> AppResult<Json<LinkPreviewResponse>> {
    state.check_link_preview_rate_limit(
        auth_user.user_id,
        LINK_PREVIEW_RATE_MAX_PER_MIN,
        LINK_PREVIEW_RATE_WINDOW,
    )?;
    let raw_url = query
        .url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::BadRequest("Vui lòng cung cấp URL hợp lệ.".to_string()))?;

    let initial_url = parse_and_validate_url(raw_url)?;
    let cache_key = initial_url.as_str().to_string();

    if let Some(cached) = get_cached_preview(&state, &cache_key) {
        return Ok(Json(cached));
    }

    // Mandatory SSRF check before any network request
    let Some((initial_host, initial_addrs)) = validate_url_ssrf(&initial_url).await? else {
        let fallback = failed_preview(cache_key.clone());
        insert_cached_preview(&state, cache_key, fallback.clone());
        return Ok(Json(fallback));
    };

    let preview = fetch_and_extract_preview(initial_url, initial_host, initial_addrs).await?;
    insert_cached_preview(&state, cache_key, preview.clone());

    Ok(Json(preview))
}

fn failed_preview(url: String) -> LinkPreviewResponse {
    LinkPreviewResponse {
        ok: false,
        url,
        title: None,
        description: None,
        image: None,
        site_name: None,
    }
}

fn parse_and_validate_url(raw_url: &str) -> AppResult<reqwest::Url> {
    if raw_url.chars().count() > MAX_URL_LEN {
        return Err(AppError::BadRequest(
            "URL quá dài (tối đa 1024 ký tự).".to_string(),
        ));
    }

    let parsed = reqwest::Url::parse(raw_url)
        .map_err(|_| AppError::BadRequest("Định dạng URL không hợp lệ.".to_string()))?;

    match parsed.scheme() {
        "http" | "https" => {}
        _ => {
            return Err(AppError::BadRequest(
                "Chỉ hỗ trợ liên kết HTTP hoặc HTTPS.".to_string(),
            ));
        }
    }

    if parsed.host_str().is_none() || parsed.port_or_known_default().is_none() {
        return Err(AppError::BadRequest(
            "URL không có tên miền hoặc cổng hợp lệ.".to_string(),
        ));
    }

    Ok(parsed)
}

fn is_blocked_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    let is_this_net = octets[0] == 0; // 0.0.0.0/8
    let is_cgnat = octets[0] == 100 && (octets[1] & 0xC0) == 64; // 100.64.0.0/10
    let is_benchmark = octets[0] == 198 && (octets[1] & 0xFE) == 18; // 198.18.0.0/15
    let is_reserved_future = (octets[0] & 0xF0) == 240; // 240.0.0.0/4

    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_multicast()
        || ip.is_broadcast()
        || is_this_net
        || is_cgnat
        || is_benchmark
        || is_reserved_future
}

fn is_blocked_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_blocked_ipv4(v4);
    }

    let segments = ip.segments();
    // IPv4-compatible IPv6 (::/96, deprecated RFC 4291)
    let is_ipv4_compatible = segments[0..6] == [0, 0, 0, 0, 0, 0];
    // NAT64 well-known prefix (64:ff9b::/96) and local-use NAT64 (64:ff9b:1::/48)
    let is_nat64 = segments[0] == 0x0064
        && segments[1] == 0xff9b
        && (segments[2..6] == [0, 0, 0, 0] || segments[2] == 0x0001);
    // 6to4 prefix (2002::/16)
    let is_6to4 = segments[0] == 0x2002;

    let first_segment = segments[0];
    let is_unique_local = (first_segment & 0xfe00) == 0xfc00; // fc00::/7
    let is_link_local = (first_segment & 0xffc0) == 0xfe80; // fe80::/10

    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || is_unique_local
        || is_link_local
        || is_ipv4_compatible
        || is_nat64
        || is_6to4
}

fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => is_blocked_ipv6(v6),
    }
}

/// Returns `Ok(Some((host, addrs)))` if the host resolved to at least one public IP and NO blocked IPs.
/// Returns `Ok(None)` if DNS lookup failed or returned no addresses.
/// Returns `Err(BadRequest)` if the host or any resolved IP is in a blocked internal/private range.
async fn validate_url_ssrf(url: &reqwest::Url) -> AppResult<Option<(String, Vec<SocketAddr>)>> {
    let host = url
        .host_str()
        .ok_or_else(|| AppError::BadRequest("URL không có tên miền hợp lệ.".to_string()))?;
    let port = url
        .port_or_known_default()
        .ok_or_else(|| AppError::BadRequest("URL không có cổng hợp lệ.".to_string()))?;

    let bare_host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(literal_ip) = bare_host.parse::<IpAddr>() {
        if is_blocked_ip(literal_ip) {
            return Err(AppError::BadRequest(
                "Không được phép truy cập địa chỉ mạng nội bộ hoặc riêng tư.".to_string(),
            ));
        }
        return Ok(Some((
            bare_host.to_string(),
            vec![SocketAddr::new(literal_ip, port)],
        )));
    }

    let resolved = match tokio::net::lookup_host((bare_host, port)).await {
        Ok(addrs) => addrs.collect::<Vec<_>>(),
        Err(_) => return Ok(None),
    };

    if resolved.is_empty() {
        return Ok(None);
    }

    for addr in &resolved {
        if is_blocked_ip(addr.ip()) {
            return Err(AppError::BadRequest(
                "Không được phép truy cập địa chỉ mạng nội bộ hoặc riêng tư.".to_string(),
            ));
        }
    }

    Ok(Some((bare_host.to_string(), resolved)))
}

async fn fetch_and_extract_preview(
    initial_url: reqwest::Url,
    initial_host: String,
    initial_addrs: Vec<SocketAddr>,
) -> AppResult<LinkPreviewResponse> {
    let original_url_str = initial_url.as_str().to_string();
    let mut current_url = initial_url;
    let mut current_host = initial_host;
    let mut current_addrs = initial_addrs;

    for hop in 0..=MAX_REDIRECTS {
        let hop_client = match reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(4))
            .resolve_to_addrs(&current_host, &current_addrs)
            .build()
        {
            Ok(client) => client,
            Err(_) => return Ok(failed_preview(original_url_str)),
        };

        let mut resp = match hop_client
            .get(current_url.clone())
            .header(
                header::USER_AGENT,
                "Mozilla/5.0 (compatible; ZephordLinkPreview/1.0)",
            )
            .header(
                header::ACCEPT,
                "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
            )
            .send()
            .await
        {
            Ok(r) => r,
            Err(_) => return Ok(failed_preview(original_url_str)),
        };

        if resp.status().is_redirection() {
            if hop == MAX_REDIRECTS {
                return Ok(failed_preview(original_url_str));
            }

            let Some(location) = resp
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
            else {
                return Ok(failed_preview(original_url_str));
            };

            let next_url = match current_url.join(location) {
                Ok(u) => u,
                Err(_) => return Ok(failed_preview(original_url_str)),
            };

            let next_url = parse_and_validate_url(next_url.as_str())?;
            let Some((next_host, next_addrs)) = validate_url_ssrf(&next_url).await? else {
                return Ok(failed_preview(original_url_str));
            };

            current_url = next_url;
            current_host = next_host;
            current_addrs = next_addrs;
            continue;
        }

        if !resp.status().is_success() {
            return Ok(failed_preview(original_url_str));
        }

        let is_html = resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|ct| {
                let lower = ct.to_ascii_lowercase();
                lower.contains("text/html") || lower.contains("application/xhtml+xml")
            })
            .unwrap_or(false);

        if !is_html {
            return Ok(failed_preview(original_url_str));
        }

        let mut body_bytes = Vec::with_capacity(64 * 1024);
        while let Ok(Some(chunk)) = resp.chunk().await {
            let remaining = MAX_HTML_BYTES.saturating_sub(body_bytes.len());
            if remaining == 0 {
                break;
            }
            if chunk.len() <= remaining {
                body_bytes.extend_from_slice(&chunk);
            } else {
                body_bytes.extend_from_slice(&chunk[..remaining]);
                break;
            }
        }

        let html = String::from_utf8_lossy(&body_bytes);
        let mut meta = extract_html_metadata(&html, &current_url);

        if let Some(ref img_url_str) = meta.image {
            let safe_image = match parse_and_validate_url(img_url_str) {
                Ok(img_url) => {
                    let same_origin_host = img_url.host_str() == current_url.host_str()
                        && img_url.port_or_known_default()
                            == current_url.port_or_known_default();
                    if same_origin_host {
                        true
                    } else {
                        matches!(
                            tokio::time::timeout(
                                Duration::from_secs(2),
                                validate_url_ssrf(&img_url)
                            )
                            .await,
                            Ok(Ok(Some(_)))
                        )
                    }
                }
                Err(_) => false,
            };
            if !safe_image {
                meta.image = None;
            }
        }

        if meta.title.is_none() && meta.description.is_none() && meta.image.is_none() {
            return Ok(failed_preview(original_url_str));
        }

        return Ok(LinkPreviewResponse {
            ok: true,
            url: original_url_str,
            title: meta.title,
            description: meta.description,
            image: meta.image,
            site_name: meta.site_name,
        });
    }

    Ok(failed_preview(original_url_str))
}

struct ExtractedMeta {
    title: Option<String>,
    description: Option<String>,
    image: Option<String>,
    site_name: Option<String>,
}

fn extract_html_metadata(html: &str, base_url: &reqwest::Url) -> ExtractedMeta {
    let mut og_title: Option<String> = None;
    let mut og_description: Option<String> = None;
    let mut meta_description: Option<String> = None;
    let mut og_image: Option<String> = None;
    let mut og_site_name: Option<String> = None;

    let lower_html = html.to_ascii_lowercase();

    // Scan <meta ...> tags
    let mut search_pos = 0;
    while let Some(rel_start) = lower_html[search_pos..].find("<meta") {
        let tag_start = search_pos + rel_start;
        let Some(rel_end) = html[tag_start..].find('>') else {
            break;
        };
        let tag_end = tag_start + rel_end + 1;
        let tag_slice = &html[tag_start..tag_end];

        let key = extract_attr(tag_slice, "property")
            .or_else(|| extract_attr(tag_slice, "name"))
            .map(|k| k.trim().to_ascii_lowercase());
        let content = extract_attr(tag_slice, "content");

        if let (Some(key), Some(content)) = (key, content) {
            let decoded = clean_text(&content);
            if !decoded.is_empty() {
                match key.as_str() {
                    "og:title" if og_title.is_none() => og_title = Some(decoded),
                    "og:description" if og_description.is_none() => {
                        og_description = Some(decoded)
                    }
                    "description" if meta_description.is_none() => {
                        meta_description = Some(decoded)
                    }
                    "og:image" if og_image.is_none() => og_image = Some(decoded),
                    "og:site_name" if og_site_name.is_none() => og_site_name = Some(decoded),
                    _ => {}
                }
            }
        }

        search_pos = tag_end;
    }

    let html_title = extract_title_tag(html, &lower_html);
    let title = og_title
        .or(html_title)
        .map(|t| truncate_chars(&t, TITLE_MAX_CHARS));
    let description = og_description
        .or(meta_description)
        .map(|d| truncate_chars(&d, DESCRIPTION_MAX_CHARS));

    let image = og_image.and_then(|raw_img| {
        base_url.join(&raw_img).ok().and_then(|u| {
            if matches!(u.scheme(), "http" | "https") {
                Some(u.to_string())
            } else {
                None
            }
        })
    });

    let site_name = og_site_name.or_else(|| {
        base_url
            .host_str()
            .map(|h| h.trim_start_matches("www.").to_string())
    });

    ExtractedMeta {
        title,
        description,
        image,
        site_name,
    }
}

fn extract_title_tag(html: &str, lower_html: &str) -> Option<String> {
    let start_open = lower_html.find("<title")?;
    let rel_gt = html[start_open..].find('>')?;
    let content_start = start_open + rel_gt + 1;
    let rel_close = lower_html[content_start..].find("</title>")?;
    let raw = &html[content_start..content_start + rel_close];
    let cleaned = clean_text(raw);
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn extract_attr(tag: &str, attr_name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let name_len = attr_name.len();
    let mut i = 0;

    while i + name_len < bytes.len() {
        let pos = lower[i..].find(attr_name)?;
        let idx = i + pos;

        // Ensure attribute name starts on a word boundary
        let valid_before = idx == 0
            || bytes[idx - 1].is_ascii_whitespace()
            || bytes[idx - 1] == b'<'
            || bytes[idx - 1] == b'/';

        if !valid_before {
            i = idx + name_len;
            continue;
        }

        let mut cursor = idx + name_len;
        while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
            cursor += 1;
        }

        if cursor >= bytes.len() || bytes[cursor] != b'=' {
            i = idx + name_len;
            continue;
        }

        cursor += 1;
        while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
            cursor += 1;
        }

        if cursor >= bytes.len() {
            return None;
        }

        let quote = bytes[cursor];
        if quote == b'"' || quote == b'\'' {
            let val_start = cursor + 1;
            if let Some(rel_end) = tag[val_start..].find(quote as char) {
                return Some(tag[val_start..val_start + rel_end].to_string());
            }
            return None;
        } else {
            let val_start = cursor;
            let mut val_end = val_start;
            while val_end < bytes.len()
                && !bytes[val_end].is_ascii_whitespace()
                && bytes[val_end] != b'>'
            {
                val_end += 1;
            }
            return Some(tag[val_start..val_end].to_string());
        }
    }

    None
}

fn clean_text(raw: &str) -> String {
    let decoded = decode_html_entities(raw);
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;

    while let Some(amp_idx) = rest.find('&') {
        out.push_str(&rest[..amp_idx]);
        let after_amp = &rest[amp_idx..];

        if let Some(semi_idx) = after_amp.find(';') {
            if semi_idx <= 12 {
                let entity = &after_amp[..=semi_idx];
                if let Some(ch) = decode_single_entity(entity) {
                    out.push(ch);
                    rest = &after_amp[semi_idx + 1..];
                    continue;
                }
            }
        }

        out.push('&');
        rest = &after_amp[1..];
    }

    out.push_str(rest);
    out
}

fn decode_single_entity(entity: &str) -> Option<char> {
    match entity {
        "&amp;" => Some('&'),
        "&quot;" => Some('"'),
        "&#39;" | "&#039;" | "&apos;" => Some('\''),
        "&lt;" => Some('<'),
        "&gt;" => Some('>'),
        "&nbsp;" => Some(' '),
        _ if entity.starts_with("&#x") || entity.starts_with("&#X") => {
            let hex = &entity[3..entity.len() - 1];
            u32::from_str_radix(hex, 16).ok().and_then(char::from_u32)
        }
        _ if entity.starts_with("&#") => {
            let dec = &entity[2..entity.len() - 1];
            dec.parse::<u32>().ok().and_then(char::from_u32)
        }
        _ => None,
    }
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let mut chars = text.chars();
    let truncated: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{}...", truncated.trim_end())
    } else {
        truncated
    }
}

fn get_cached_preview(state: &AppState, key: &str) -> Option<LinkPreviewResponse> {
    let now = Instant::now();
    if let Some(entry) = state.link_preview_cache.get(key) {
        if entry.expires_at > now {
            return Some(entry.payload.clone());
        }
    }
    state.link_preview_cache.remove_if(key, |_, v| v.expires_at <= now);
    None
}

fn insert_cached_preview(state: &AppState, key: String, payload: LinkPreviewResponse) {
    let now = Instant::now();
    if state.link_preview_cache.len() >= CACHE_MAX_ENTRIES {
        state.link_preview_cache.retain(|_, v| v.expires_at > now);

        if state.link_preview_cache.len() >= CACHE_MAX_ENTRIES {
            let mut entries: Vec<(String, Instant)> = state
                .link_preview_cache
                .iter()
                .map(|entry| (entry.key().clone(), entry.value().expires_at))
                .collect();
            entries.sort_by_key(|(_, exp)| *exp);

            let to_remove = (state.link_preview_cache.len() + 1).saturating_sub(CACHE_MAX_ENTRIES);
            for (old_key, _) in entries.into_iter().take(to_remove) {
                state.link_preview_cache.remove(&old_key);
            }
        }
    }

    state.link_preview_cache.insert(
        key,
        CachedLinkPreview {
            payload,
            expires_at: now + CACHE_TTL,
        },
    );
}
