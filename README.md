# Zephord (ZP)

A lightweight, cross-platform communication application (Web & Desktop) inspired by Discord, built for real-time messaging, voice calls, and low-latency screen sharing.

## ✨ Key Features

- **Real-time Messaging & Media:** Instant chat, DM calls, file/image attachments, custom avatars, and soundboard support.
- **Voice & Low-Latency Screen Sharing:** Powered by **LiveKit** for stable voice channels and smooth screen-sharing stages.
- **Security & Access Control:**
  - **Authentication:** Secure JWT-based authentication.
  - **OTP Verification:** Account registration protected by email OTP verification via a lightweight Google Apps Script webhook.
  - **Role-Based Access Control (RBAC):** Custom server role hierarchy with drag-and-drop management and "View as Role" permission testing.
- **Native Desktop App:** Packaged as a lightweight Windows `.exe` (NSIS installer) using **Tauri** with a minimalist dark purple-pink UI.

## 🛠️ Tech Stack

- **Backend:** Rust, PostgreSQL (Supabase), JWT
- **Desktop & Frontend:** Tauri, TypeScript
- **Real-time & Storage:** LiveKit (Voice/Video), Supabase Storage
- **Email Service:** Google Apps Script Webhook (OTP Mailer)
- **Deployment:** Render

## 📸 Screenshots

### Main Interface (Friends & Direct Messages)
![Zephord Main UI](docs/screenshots/home.png)

### Profile Settings & Live Preview
![Zephord Profile Settings](docs/screenshots/profile.png)


## 📁 Project Structure

```text
Zephord/
├── backend/    # Rust API server, auth, RBAC, and LiveKit/Supabase integration
├── desktop/    # Tauri + TypeScript desktop & web client
└── docs/       # Architecture notes and setup documentation
