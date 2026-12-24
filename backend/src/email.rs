use serde::{Deserialize, Serialize};

use crate::{
    config::Config,
    error::{AppError, AppResult},
};

const MAIL_DELIVERY_ERROR_MSG: &str =
    "Không thể gửi email xác thực lúc này, vui lòng thử lại sau.";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MailWebhookPayload<'a> {
    secret: &'a str,
    to: &'a str,
    subject: String,
    sender_name: &'a str,
    text: String,
    html: String,
}

#[derive(Debug, Deserialize)]
struct MailWebhookResponse {
    ok: Option<bool>,
    error: Option<String>,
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

async fn send_mail_webhook(
    mail_http_client: &reqwest::Client,
    config: &Config,
    to_email: &str,
    subject: String,
    text: String,
    html: String,
) -> AppResult<()> {
    let Some(webhook_url) = config.mail_webhook_url.as_deref() else {
        if config.is_production {
            tracing::error!("MAIL_WEBHOOK_URL is missing in production environment");
            return Err(AppError::ServiceUnavailable(
                "Hệ thống gửi email xác thực chưa được cấu hình. Vui lòng liên hệ quản trị viên."
                    .to_string(),
            ));
        }

        tracing::warn!(
            email = %to_email,
            subject = %subject,
            "[DEV MODE] MAIL_WEBHOOK_URL chưa được cấu hình — Email gửi tới {}: {}",
            to_email,
            text
        );
        return Ok(());
    };

    let payload = MailWebhookPayload {
        secret: config.mail_webhook_secret.as_deref().unwrap_or(""),
        to: to_email,
        subject,
        sender_name: &config.mail_sender_name,
        text,
        html,
    };

    let response = mail_http_client
        .post(webhook_url)
        .json(&payload)
        .send()
        .await
        .map_err(|err| {
            tracing::error!(error = %err, to = %to_email, "Failed to call Google Apps Script mail webhook");
            AppError::BadGateway(MAIL_DELIVERY_ERROR_MSG.to_string())
        })?;

    let status = response.status();
    let body_text = response.text().await.unwrap_or_default();

    if !status.is_success() {
        tracing::error!(
            status = %status,
            to = %to_email,
            body = %body_text,
            "Mail webhook returned non-success HTTP status"
        );
        return Err(AppError::BadGateway(MAIL_DELIVERY_ERROR_MSG.to_string()));
    }

    if body_text.trim().is_empty() {
        return Ok(());
    }

    match serde_json::from_str::<MailWebhookResponse>(&body_text) {
        Ok(parsed) => {
            if parsed.ok == Some(false) {
                tracing::error!(
                    to = %to_email,
                    webhook_error = ?parsed.error,
                    body = %body_text,
                    "Mail webhook reported ok=false"
                );
                return Err(AppError::BadGateway(MAIL_DELIVERY_ERROR_MSG.to_string()));
            }
            Ok(())
        }
        Err(parse_err) => {
            tracing::error!(
                to = %to_email,
                error = %parse_err,
                body = %body_text,
                "Mail webhook returned unexpected non-JSON response"
            );
            Err(AppError::BadGateway(MAIL_DELIVERY_ERROR_MSG.to_string()))
        }
    }
}

/// Sends a Vietnamese HTML registration OTP email via Google Apps Script HTTPS Webhook.
pub async fn send_registration_otp_email(
    mail_http_client: &reqwest::Client,
    config: &Config,
    to_email: &str,
    to_name: &str,
    otp_code: &str,
) -> AppResult<()> {
    let safe_name = escape_html(to_name);
    let safe_otp = escape_html(otp_code);
    let subject = format!("[Zephord] Mã xác thực tài khoản: {otp_code}");
    let text = format!(
        "Xin chào {to_name},\n\n\
        Mã xác thực tài khoản Zephord của bạn là: {otp_code}\n\n\
        Mã có hiệu lực trong 5 phút. Tuyệt đối không chia sẻ mã này cho bất kỳ ai.\n\
        Nếu không phải bạn yêu cầu đăng ký, hãy bỏ qua email này.\n\n\
        — Zephord"
    );

    let html = format!(
        r##"<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light dark" />
  <meta name="supported-color-schemes" content="light dark" />
  <title>Mã xác thực tài khoản Zephord</title>
</head>
<body style="margin:0;padding:0;background-color:#0b0714;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#0b0714" style="background-color:#0b0714;padding:32px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#130d21" style="max-width:520px;background-color:#130d21;border:1px solid #4c1d95;border-radius:18px;overflow:hidden;">
          <tr>
            <td bgcolor="#1e1233" style="background-color:#1e1233;padding:26px 30px 20px;border-bottom:1px solid #3b1d6a;">
              <div style="font-size:16px;font-weight:900;letter-spacing:0.24em;color:#e879f9;text-transform:uppercase;line-height:1.2;">ZEPHORD</div>
              <h1 style="margin:10px 0 0;font-size:21px;line-height:1.35;font-weight:700;color:#ffffff;">Xác thực địa chỉ email của bạn</h1>
            </td>
          </tr>
          <tr>
            <td bgcolor="#130d21" style="background-color:#130d21;padding:28px 30px 24px;">
              <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#e5e7eb;">
                Xin chào <strong style="color:#ffffff;">{safe_name}</strong>,
              </p>
              <p style="margin:0 0 22px;font-size:14px;line-height:1.6;color:#c4b5fd;">
                Cảm ơn bạn đã đăng ký tài khoản <strong style="color:#f0abfc;">Zephord</strong>. Hãy nhập mã xác thực gồm 6 chữ số bên dưới để hoàn tất:
              </p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 22px;">
                <tr>
                  <td align="center" bgcolor="#1f1436" style="background-color:#1f1436;border:1px solid #a855f7;border-radius:14px;padding:20px 16px;">
                    <span style="display:inline-block;font-family:'Cascadia Code','Fira Code',Consolas,'Courier New',monospace;font-size:32px;font-weight:800;letter-spacing:8px;line-height:1.2;color:#ffffff;padding-left:8px;">{safe_otp}</span>
                  </td>
                </tr>
              </table>
              <p style="margin:0 0 12px;font-size:13px;line-height:1.6;color:#d8ccf0;">
                Mã xác thực này có hiệu lực trong <strong style="color:#ffffff;">5 phút</strong>.
              </p>
              <p style="margin:0 0 12px;font-size:13px;line-height:1.6;color:#fca5a5;">
                Cảnh báo bảo mật: Tuyệt đối không chia sẻ mã này cho bất kỳ ai, kể cả người tự xưng là quản trị viên Zephord.
              </p>
              <p style="margin:0;font-size:12px;line-height:1.5;color:#9a8ec2;">
                Nếu không phải bạn yêu cầu tạo tài khoản, bạn có thể bỏ qua email này một cách an toàn.
              </p>
            </td>
          </tr>
          <tr>
            <td bgcolor="#0e0919" style="background-color:#0e0919;padding:15px 30px;border-top:1px solid #2e1854;font-size:11px;line-height:1.5;color:#8c7fb5;text-align:center;">
              Zephord — Trò chuyện &amp; Voice siêu nhẹ cho game thủ và bạn bè
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"##
    );

    send_mail_webhook(mail_http_client, config, to_email, subject, text, html).await
}

/// Sends a Vietnamese HTML password-reset OTP email via Google Apps Script HTTPS Webhook.
pub async fn send_password_reset_otp_email(
    mail_http_client: &reqwest::Client,
    config: &Config,
    to_email: &str,
    to_name: &str,
    otp_code: &str,
) -> AppResult<()> {
    let safe_name = escape_html(to_name);
    let safe_otp = escape_html(otp_code);
    let subject = format!("[Zephord] Mã đặt lại mật khẩu: {otp_code}");
    let text = format!(
        "Xin chào {to_name},\n\n\
        Bạn vừa yêu cầu đặt lại mật khẩu cho tài khoản Zephord.\n\
        Mã xác thực (OTP) của bạn là: {otp_code}\n\n\
        Mã có hiệu lực trong 5 phút. Tuyệt đối không chia sẻ mã này cho bất kỳ ai.\n\
        Nếu không phải bạn yêu cầu đặt lại mật khẩu, hãy bỏ qua email này.\n\n\
        — Zephord"
    );

    let html = format!(
        r##"<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light dark" />
  <meta name="supported-color-schemes" content="light dark" />
  <title>Đặt lại mật khẩu Zephord</title>
</head>
<body style="margin:0;padding:0;background-color:#0b0714;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#0b0714" style="background-color:#0b0714;padding:32px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#130d21" style="max-width:520px;background-color:#130d21;border:1px solid #4c1d95;border-radius:18px;overflow:hidden;">
          <tr>
            <td bgcolor="#1e1233" style="background-color:#1e1233;padding:26px 30px 20px;border-bottom:1px solid #3b1d6a;">
              <div style="font-size:16px;font-weight:900;letter-spacing:0.24em;color:#e879f9;text-transform:uppercase;line-height:1.2;">ZEPHORD</div>
              <h1 style="margin:10px 0 0;font-size:21px;line-height:1.35;font-weight:700;color:#ffffff;">Đặt lại mật khẩu tài khoản</h1>
            </td>
          </tr>
          <tr>
            <td bgcolor="#130d21" style="background-color:#130d21;padding:28px 30px 24px;">
              <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#e5e7eb;">
                Xin chào <strong style="color:#ffffff;">{safe_name}</strong>,
              </p>
              <p style="margin:0 0 22px;font-size:14px;line-height:1.6;color:#c4b5fd;">
                Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản <strong style="color:#f0abfc;">Zephord</strong> của bạn. Hãy nhập mã OTP 6 chữ số bên dưới để tiếp tục:
              </p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 22px;">
                <tr>
                  <td align="center" bgcolor="#1f1436" style="background-color:#1f1436;border:1px solid #a855f7;border-radius:14px;padding:20px 16px;">
                    <span style="display:inline-block;font-family:'Cascadia Code','Fira Code',Consolas,'Courier New',monospace;font-size:32px;font-weight:800;letter-spacing:8px;line-height:1.2;color:#ffffff;padding-left:8px;">{safe_otp}</span>
                  </td>
                </tr>
              </table>
              <p style="margin:0 0 12px;font-size:13px;line-height:1.6;color:#d8ccf0;">
                Mã xác thực này có hiệu lực trong <strong style="color:#ffffff;">5 phút</strong>.
              </p>
              <p style="margin:0 0 12px;font-size:13px;line-height:1.6;color:#fca5a5;">
                Cảnh báo bảo mật: Tuyệt đối không chia sẻ mã này cho bất kỳ ai. Nếu bạn không thực hiện yêu cầu này, hãy bỏ qua email.
              </p>
            </td>
          </tr>
          <tr>
            <td bgcolor="#0e0919" style="background-color:#0e0919;padding:15px 30px;border-top:1px solid #2e1854;font-size:11px;line-height:1.5;color:#8c7fb5;text-align:center;">
              Zephord — Trò chuyện &amp; Voice siêu nhẹ cho game thủ và bạn bè
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"##
    );

    send_mail_webhook(mail_http_client, config, to_email, subject, text, html).await
}
