mod auth;
mod config;
mod email;
mod error;
mod models;
mod permissions;
mod routes;
mod state;
mod ws;

use anyhow::Context;
use axum::http::HeaderValue;
use dashmap::DashMap;
use sqlx::postgres::PgPoolOptions;
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::sync::RwLock;
use tower_http::cors::{AllowOrigin, Any, CorsLayer};
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt, EnvFilter};

use crate::{config::Config, state::AppState, ws::hub::WsHub};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    dotenvy::dotenv().ok();

    let is_prod = std::env::var("RENDER").is_ok()
        || std::env::var("APP_ENV")
            .map(|v| v.eq_ignore_ascii_case("production"))
            .unwrap_or(false);
    let default_log = if is_prod {
        "backend=info,warn"
    } else {
        "backend=debug,info"
    };

    tracing_subscriber::registry()
        .with(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new(default_log)),
        )
        .with(tracing_subscriber::fmt::layer())
        .init();

    let config = Arc::new(Config::from_env()?);

    let pool = PgPoolOptions::new()
        .min_connections(2)
        .max_connections(10)
        .acquire_timeout(Duration::from_secs(5))
        .idle_timeout(Duration::from_secs(300))
        .connect(&config.database_url)
        .await
        .context("Failed to connect to PostgreSQL")?;

    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .context("Failed to run database migrations")?;

    let http_client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .context("Failed to initialize HTTP client")?;

    let mail_http_client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::default())
        .build()
        .context("Failed to initialize mail HTTP client")?;

    let state = AppState {
        pool,
        config: Arc::clone(&config),
        ws_hub: Arc::new(WsHub::new()),
        http_client,
        mail_http_client,
        qr_sessions: Arc::new(RwLock::new(HashMap::new())),
        pending_registrations: Arc::new(RwLock::new(HashMap::new())),
        password_reset_otps: Arc::new(RwLock::new(HashMap::new())),
        login_attempts: Arc::new(DashMap::new()),
        ip_rate_limits: Arc::new(DashMap::new()),
        link_preview_rate_limits: Arc::new(DashMap::new()),
        upload_rate_limits: Arc::new(DashMap::new()),
        token_invalidated_before: Arc::new(DashMap::new()),
        active_dm_calls: Arc::new(DashMap::new()),
        link_preview_cache: Arc::new(DashMap::new()),
        gif_cache: Arc::new(DashMap::new()),
        slowmode_tracker: Arc::new(DashMap::new()),
    };

    let cors_layer = build_cors_layer(config.cors_origins.as_deref());

    let app = routes::router()
        .layer(cors_layer)
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(&config.bind_addr)
        .await
        .with_context(|| format!("Failed to bind to {}", config.bind_addr))?;

    tracing::info!("Zephord backend server listening on http://{}", config.bind_addr);

    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await
    .context("HTTP server exited with error")?;

    Ok(())
}

fn build_cors_layer(cors_origins: Option<&[String]>) -> CorsLayer {
    let Some(configured) = cors_origins else {
        tracing::info!("CORS configured as permissive (*)");
        return CorsLayer::permissive();
    };

    const TAURI_DEFAULT_ORIGINS: [&str; 4] = [
        "http://tauri.localhost",
        "https://tauri.localhost",
        "tauri://localhost",
        "http://localhost:1420",
    ];

    let mut combined: Vec<String> = Vec::with_capacity(configured.len() + TAURI_DEFAULT_ORIGINS.len());
    for origin in configured {
        if !combined.iter().any(|existing| existing.eq_ignore_ascii_case(origin)) {
            combined.push(origin.clone());
        }
    }
    for default_origin in TAURI_DEFAULT_ORIGINS {
        if !combined
            .iter()
            .any(|existing| existing.eq_ignore_ascii_case(default_origin))
        {
            combined.push(default_origin.to_string());
        }
    }

    let header_values: Vec<HeaderValue> = combined
        .iter()
        .filter_map(|origin| match HeaderValue::from_str(origin) {
            Ok(val) => Some(val),
            Err(err) => {
                tracing::warn!(origin = %origin, error = %err, "Skipping invalid CORS origin");
                None
            }
        })
        .collect();

    tracing::info!(origins = ?combined, "CORS configured with explicit allow-list");

    CorsLayer::new()
        .allow_origin(AllowOrigin::list(header_values))
        .allow_methods(Any)
        .allow_headers(Any)
}
