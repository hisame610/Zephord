use anyhow::{bail, Context, Result};
use std::env;

#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub jwt_secret: String,
    pub jwt_expiration_hours: i64,
    pub bind_addr: String,
    pub cors_origins: Option<Vec<String>>,
    pub livekit_url: String,
    pub livekit_api_key: String,
    pub livekit_api_secret: String,
    pub supabase_url: Option<String>,
    pub supabase_service_key: Option<String>,
    pub supabase_bucket: String,
    pub mail_webhook_url: Option<String>,
    pub mail_webhook_secret: Option<String>,
    pub mail_sender_name: String,
    pub klipy_api_key: Option<String>,
    pub giphy_api_key: Option<String>,
    pub is_production: bool,
}

fn required_trimmed_env(name: &str) -> Result<String> {
    let raw = env::var(name)
        .with_context(|| format!("Missing required environment variable {name}"))?;
    let trimmed = raw.trim().to_string();
    if trimmed.is_empty() {
        bail!("{name} must not be empty");
    }
    Ok(trimmed)
}

fn optional_trimmed_env(name: &str) -> Option<String> {
    match env::var(name) {
        Ok(raw) => {
            let trimmed = raw.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        Err(_) => None,
    }
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let database_url = required_trimmed_env("DATABASE_URL")?;
        let jwt_secret = required_trimmed_env("JWT_SECRET")?;

        let jwt_expiration_hours = match env::var("JWT_EXPIRATION_HOURS") {
            Ok(raw) if !raw.trim().is_empty() => {
                let hours = raw
                    .trim()
                    .parse::<i64>()
                    .context("JWT_EXPIRATION_HOURS must be a valid integer")?;
                if hours <= 0 {
                    bail!("JWT_EXPIRATION_HOURS must be greater than 0");
                }
                hours
            }
            _ => 168,
        };

        let host = optional_trimmed_env("HOST").unwrap_or_else(|| "0.0.0.0".to_string());
        let port = match env::var("PORT") {
            Ok(raw) if !raw.trim().is_empty() => {
                let parsed = raw
                    .trim()
                    .parse::<u16>()
                    .context("PORT must be a valid TCP port (1-65535)")?;
                if parsed == 0 {
                    bail!("PORT must be greater than 0");
                }
                parsed
            }
            _ => 3000,
        };
        let bind_addr = format!("{host}:{port}");

        let cors_origins = match optional_trimmed_env("CORS_ORIGINS") {
            None => None,
            Some(raw) => {
                let entries: Vec<String> = raw
                    .split(',')
                    .map(|item| item.trim().trim_end_matches('/').to_string())
                    .filter(|item| !item.is_empty())
                    .collect();
                if entries.is_empty() || entries.iter().any(|item| item == "*") {
                    None
                } else {
                    Some(entries)
                }
            }
        };

        let mut livekit_url = required_trimmed_env("LIVEKIT_URL")?
            .trim_end_matches('/')
            .to_string();
        if let Some(rest) = livekit_url.strip_prefix("https://") {
            tracing::warn!("LIVEKIT_URL uses https://; normalizing to wss://");
            livekit_url = format!("wss://{rest}");
        }
        if !livekit_url.starts_with("wss://") {
            bail!("LIVEKIT_URL must start with wss:// (got '{livekit_url}')");
        }

        let livekit_api_key = required_trimmed_env("LIVEKIT_API_KEY")?;
        let livekit_api_secret = required_trimmed_env("LIVEKIT_API_SECRET")?;

        let supabase_url = optional_trimmed_env("SUPABASE_URL")
            .map(|u| u.trim_end_matches('/').to_string());
        if supabase_url.is_none() {
            tracing::warn!("SUPABASE_URL is not set; file uploads will be disabled");
        }

        let supabase_service_key = optional_trimmed_env("SUPABASE_SERVICE_KEY");
        if supabase_service_key.is_none() {
            tracing::warn!("SUPABASE_SERVICE_KEY is not set; file uploads will be disabled");
        }

        let supabase_bucket = optional_trimmed_env("SUPABASE_BUCKET")
            .unwrap_or_else(|| "attachments".to_string());

        let mail_webhook_url = optional_trimmed_env("MAIL_WEBHOOK_URL");
        if mail_webhook_url.is_none() {
            tracing::warn!("MAIL_WEBHOOK_URL is not set; registration OTP emails will only log in dev mode");
        }
        let mail_webhook_secret = optional_trimmed_env("MAIL_WEBHOOK_SECRET");
        if mail_webhook_url.is_some() && mail_webhook_secret.is_none() {
            tracing::warn!("MAIL_WEBHOOK_SECRET is not set while MAIL_WEBHOOK_URL is configured");
        }
        let mail_sender_name = optional_trimmed_env("MAIL_SENDER_NAME")
            .unwrap_or_else(|| "Zephord".to_string());

        let klipy_api_key = optional_trimmed_env("KLIPY_API_KEY");
        let giphy_api_key = optional_trimmed_env("GIPHY_API_KEY");

        let is_production = optional_trimmed_env("APP_ENV")
            .is_some_and(|v| v.eq_ignore_ascii_case("production"))
            || env::var("RENDER").is_ok();

        if jwt_secret.len() < 32 {
            if is_production {
                bail!("JWT_SECRET quá ngắn (yêu cầu tối thiểu 32 ký tự khi chạy môi trường production)");
            } else {
                tracing::warn!(
                    len = jwt_secret.len(),
                    "JWT_SECRET ngắn hơn 32 ký tự; bắt buộc cấu hình tối thiểu 32 ký tự trên môi trường production"
                );
            }
        }

        Ok(Self {
            database_url,
            jwt_secret,
            jwt_expiration_hours,
            bind_addr,
            cors_origins,
            livekit_url,
            livekit_api_key,
            livekit_api_secret,
            supabase_url,
            supabase_service_key,
            supabase_bucket,
            mail_webhook_url,
            mail_webhook_secret,
            mail_sender_name,
            klipy_api_key,
            giphy_api_key,
            is_production,
        })
    }
}
