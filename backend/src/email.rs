use serde::Serialize;

use crate::{
    config::Config,
    error::{AppError, AppResult},
};

#[derive(Serialize)]
struct BrevoParticipant<'a> {
    email: &'a str,
    name: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BrevoSendEmailPayload<'a> {
    sender: BrevoParticipant<'a>,
    to: Vec<BrevoParticipant<'a>>,
    subject: String,
    html_content: String,
}

fn escape_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Sends a Vietnamese HTML registration OTP email via Brevo HTTP API.
pub async fn send_registration_otp_email(
    http_client: &reqwest::Client,
    config: &Config,
    to_email: &str,
    to_name: &str,
    otp_code: &str,
) -> AppResult<()> {
    let Some(api_key) = config.brevo_api_key.as_deref() else {
        if config.is_production {
            tracing::error!("BREVO_API_KEY is missing in production environment");
            return Err(AppError::ServiceUnavailable(
                "Hệ thống gửi email xác thực chưa được cấu hình. Vui lòng liên hệ quản trị viên."
                    .to_string(),
            ));
        }

        tracing::warn!(
            email = %to_email,
            otp_code = %otp_code,
            "[DEV MODE] BREVO_API_KEY chưa được cấu hình — Mã OTP đăng ký Zephord cho {} là: {}",
            to_email,
            otp_code
        );
        return Ok(());
    };

    let safe_name = escape_html(to_name);
    let spaced_otp = otp_code
        .chars()
        .map(|c| c.to_string())
        .collect::<Vec<_>>()
        .join(" ");

    let html_content = format!(
        r#"<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Mã xác thực đăng ký Zephord</title>
</head>
<body style="margin:0;padding:0;background-color:#0b0c12;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#e5e7eb;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#0b0c12;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background-color:#151621;border:1px solid rgba(217,70,239,0.28);border-radius:18px;overflow:hidden;box-shadow:0 20px 45px rgba(0,0,0,0.45);">
          <tr>
            <td style="padding:28px 32px 20px;background:linear-gradient(135deg, rgba(139,61,255,0.28) 0%, rgba(217,70,239,0.22) 100%);border-bottom:1px solid rgba(255,255,255,0.08);">
              <div style="font-size:12px;font-weight:800;letter-spacing:0.24em;color:#e879f9;text-transform:uppercase;">ZEPHORD</div>
              <h1 style="margin:8px 0 0;font-size:22px;line-height:1.3;font-weight:700;color:#ffffff;">Xác thực địa chỉ email của bạn</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 32px;">
              <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#d1d5db;">
                Xin chào <strong style="color:#ffffff;">{safe_name}</strong>,
              </p>
              <p style="margin:0 0 22px;font-size:14px;line-height:1.6;color:#b5bac1;">
                Cảm ơn bạn đã đăng ký tài khoản <strong style="color:#e879f9;">Zephord</strong>. Hãy nhập mã xác thực gồm 6 chữ số bên dưới để hoàn tất tạo tài khoản:
              </p>
              <div style="margin:0 0 22px;padding:20px 16px;text-align:center;background:linear-gradient(135deg, rgba(139,61,255,0.16) 0%, rgba(217,70,239,0.16) 100%);border:1px solid rgba(217,70,239,0.45);border-radius:14px;">
                <div style="font-size:34px;font-weight:800;letter-spacing:0.22em;color:#ffffff;font-family:'Cascadia Code','Fira Code',Consolas,monospace;">{spaced_otp}</div>
              </div>
              <p style="margin:0 0 12px;font-size:13px;line-height:1.6;color:#b5bac1;">
                Mã xác thực này có hiệu lực trong <strong style="color:#ffffff;">5 phút</strong>. Vì lý do bảo mật, tuyệt đối không chia sẻ mã này cho bất kỳ ai.
              </p>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#8e9297;">
                Nếu không phải bạn yêu cầu tạo tài khoản này, hãy bỏ qua email này.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 32px;background-color:#10111a;border-top:1px solid rgba(255,255,255,0.06);font-size:11px;color:#6d6f78;text-align:center;">
              Zephord — Trò chuyện &amp; Voice siêu nhẹ cho game thủ và bạn bè
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"#
    );

    let payload = BrevoSendEmailPayload {
        sender: BrevoParticipant {
            email: &config.brevo_sender_email,
            name: &config.brevo_sender_name,
        },
        to: vec![BrevoParticipant {
            email: to_email,
            name: to_name,
        }],
        subject: format!("[Zephord] Mã xác thực đăng ký tài khoản: {otp_code}"),
        html_content,
    };

    let response = http_client
        .post("https://api.brevo.com/v3/smtp/email")
        .header("api-key", api_key)
        .header("accept", "application/json")
        .json(&payload)
        .send()
        .await
        .map_err(|err| {
            tracing::error!(error = %err, "Failed to call Brevo SMTP HTTP API");
            AppError::ServiceUnavailable(
                "Không thể gửi email xác thực lúc này. Vui lòng kiểm tra lại địa chỉ email hoặc thử lại sau."
                    .to_string(),
            )
        })?;

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        tracing::error!(status = %status, body = %body, "Brevo API rejected email request");
        return Err(AppError::ServiceUnavailable(
            "Không thể gửi email xác thực lúc này. Vui lòng kiểm tra lại địa chỉ email hoặc thử lại sau."
                .to_string(),
        ));
    }

    Ok(())
}
