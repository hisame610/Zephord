# Kiến trúc & Quy ước Dự án — Zephord

Tài liệu này mô tả kiến trúc tổng thể và các quy ước kỹ thuật bắt buộc cho **Zephord** — ứng dụng chat và voice nhẹ hơn Discord, được tổ chức theo mô hình **monorepo**.

---

## 1. Tổng quan & Cấu trúc Monorepo

Mục tiêu của dự án **Zephord** là xây dựng một ứng dụng giao tiếp (text chat và voice) gọn nhẹ, hiệu năng cao và tiết kiệm tài nguyên hơn Discord.

Cấu trúc thư mục dự kiến:

```text
.
├── backend/          # API server & WebSocket gateway (Rust)
├── desktop/          # Ứng dụng desktop đa nền tảng (Tauri v2 + React)
├── docs/             # Tài liệu kiến trúc và đặc tả kỹ thuật
│   └── ARCHITECTURE.md
└── .gitignore
```

---

## 2. Ngăn xếp công nghệ (Tech Stack)

### `backend/` (Rust)
- **Web framework:** Axum
- **Async runtime:** Tokio
- **Database & ORM/Query:** SQLx với PostgreSQL
- **Password hashing:** Argon2 (`argon2`, Argon2id)
- **Xác thực:** JWT (`jsonwebtoken`)
- **Voice SFU integration:** `livekit-api`
- **Xử lý lỗi:** `thiserror`, `anyhow`

### `desktop/` (Tauri v2)
- **Desktop shell:** Tauri v2
- **UI framework:** React + TypeScript
- **Styling:** Tailwind CSS
- **State management:** Zustand
- **Voice client:** `livekit-client`

---

## 3. Quy ước REST API

- **Tiền tố (Prefix):** Mọi endpoint REST đều phải đặt dưới tiền tố `/api/v1` (ví dụ: `/api/v1/auth/login`, `/api/v1/channels`, `/api/v1/messages`).
- **Xác thực (Authentication):**
  - Sử dụng Bearer JWT token qua HTTP header: `Authorization: Bearer <jwt>`.
  - Ngoại trừ các route công khai (như đăng ký, đăng nhập, health check), mọi route dưới `/api/v1` đều phải xác thực JWT trước khi xử lý logic nghiệp vụ.
- **Định dạng dữ liệu:** Request và response mặc định sử dụng JSON (`Content-Type: application/json`) với HTTP status code chuẩn REST.

---

## 4. Quy ước WebSocket

- **Endpoint:** Đặt tại `/ws?token=<jwt>`.
- **Xác thực:** Token JWT truyền qua query parameter `token` phải được kiểm tra và giải mã hợp lệ trước khi nâng cấp kết nối HTTP lên WebSocket. Nếu token thiếu, sai hoặc hết hạn, từ chối kết nối ngay ở bước handshake.
- **Mục đích:** Truyền tải các sự kiện thời gian thực (real-time) như tin nhắn mới, trạng thái hiện diện (presence), trạng thái người dùng trong kênh thoại và thông báo hệ thống.

---

## 5. Quy ước Voice (LiveKit)

- **Cấp quyền tham gia phòng:** `backend/` sử dụng crate `livekit-api` để tạo và ký LiveKit access token dựa trên quyền của người dùng, trả về thông qua REST API dưới `/api/v1`.
- **Kết nối từ client:** `desktop/` sử dụng `livekit-client` kết nối trực tiếp tới LiveKit server bằng token do backend cấp; không lưu hay nhúng API secret của LiveKit ở phía client.

---

## 6. Quy ước SQLx & Database

- **Luôn dùng runtime query:** Mọi truy vấn PostgreSQL phải sử dụng các hàm runtime như:
  - `sqlx::query(...)`
  - `sqlx::query_as::<_, T>(...)` kết hợp `#[derive(sqlx::FromRow)]`
  - `sqlx::query_scalar::<_, T>(...)`
- **KHÔNG dùng macro compile-time:** Tuyệt đối không sử dụng `sqlx::query!`, `sqlx::query_as!`, `sqlx::query_scalar!` để tránh lỗi biên dịch khi môi trường build chưa kết nối tới database hoặc chưa có `DATABASE_URL` / offline `.sqlx` cache.

---

## 7. Quy ước Xử lý lỗi (Error Handling)

- **Kiểu lỗi rõ ràng:** Định nghĩa lỗi ứng dụng/domain bằng `thiserror` (và dùng `anyhow` cho ngữ cảnh khởi tạo hoặc bọc lỗi nội bộ khi phù hợp).
- **Ánh xạ HTTP response:** Implement `axum::response::IntoResponse` cho kiểu lỗi của ứng dụng để trả về mã lỗi HTTP và payload JSON nhất quán, không làm lộ chi tiết nhạy cảm của hệ thống ra client.
- **KHÔNG dùng `.unwrap()` trong route handler:** Tuyệt đối không gọi `.unwrap()` (và tránh `.expect()`) trong các route handler, middleware hoặc luồng xử lý request/WebSocket. Mọi kết quả có thể lỗi phải được xử lý tường minh hoặc lan truyền bằng toán tử `?`.

---

## 8. Bảo mật & Cấu hình

- **Mật khẩu:** Hash mật khẩu bằng **Argon2** (khuyến nghị Argon2id với salt ngẫu nhiên), không bao giờ lưu hoặc log mật khẩu dạng plaintext.
- **Biến môi trường:** Các khóa bí mật và thông tin kết nối (`DATABASE_URL`, `JWT_SECRET`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, v.v.) được nạp qua biến môi trường / file `.env`. File `.env` và các tệp nhạy cảm khác phải luôn nằm trong `.gitignore`.

---

## 9. Đặc tả API REST (Giai đoạn 1)

Mọi endpoint có yêu cầu xác thực sử dụng header:
`Authorization: Bearer <jwt>`

Khi xảy ra lỗi, backend trả về HTTP status code phù hợp kèm JSON:
```json
{ "error": "Mô tả lỗi" }
```

### 9.1. Health & Xác thực

- **`GET /health`** (Public)
  - Response `200 OK`:
    ```json
    { "status": "ok" }
    ```

- **`POST /api/v1/auth/register`** (Public)
  - Request:
    ```json
    {
      "username": "alice",
      "email": "alice@example.com",
      "password": "password123",
      "display_name": "Alice"
    }
    ```
    (`display_name` là tùy chọn)
  - Response `201 Created`:
    ```json
    {
      "token": "<jwt>",
      "user": {
        "id": "uuid",
        "username": "alice",
        "email": "alice@example.com",
        "display_name": "Alice",
        "avatar_url": null,
        "status": "online",
        "created_at": "2026-12-11T00:00:00Z",
        "updated_at": "2026-12-11T00:00:00Z"
      }
    }
    ```

- **`POST /api/v1/auth/login`** (Public)
  - Request:
    ```json
    {
      "email": "alice@example.com",
      "password": "password123"
    }
    ```
  - Response `200 OK`: Giống `POST /api/v1/auth/register` (`{ "token": "<jwt>", "user": { ... } }`).

- **`GET /api/v1/auth/me`** (Yêu cầu JWT)
  - Response `200 OK`: Object `user` (không bao gồm `password_hash`).

- **`PATCH /api/v1/users/me`** (Yêu cầu JWT)
  - Cập nhật hồ sơ cá nhân của user hiện tại. Có thể bỏ qua trường không muốn đổi, hoặc truyền `null` / `""` cho `display_name`, `avatar_url` để xóa.
  - Request:
    ```json
    {
      "display_name": "Alice Nguyen",
      "avatar_url": "https://your-project.supabase.co/storage/v1/object/public/attachments/...",
      "status": "dnd"
    }
    ```
    (`status` nhận một trong các giá trị: `"online"`, `"idle"`, `"dnd"`, `"offline"`)
  - Response `200 OK`: Object `UserResponse` mới.

### 9.2. Server, Channel & Invite

- **`POST /api/v1/servers`** (Yêu cầu JWT)
  - Tạo server mới, thêm creator vào `server_members` với vai trò `owner`, và tự động tạo sẵn 2 channel: `"general"` (`kind: "text"`) và `"Lounge"` (`kind: "voice"`).
  - Request:
    ```json
    {
      "name": "My Server",
      "icon_url": null
    }
    ```
    (`icon_url` là tùy chọn)
  - Response `201 Created`:
    ```json
    {
      "id": "uuid",
      "name": "My Server",
      "icon_url": null,
      "owner_id": "uuid",
      "my_permissions": 32767,
      "created_at": "2026-12-11T00:00:00Z",
      "updated_at": "2026-12-11T00:00:00Z",
      "channels": [
        {
          "id": "uuid",
          "server_id": "uuid",
          "name": "general",
          "kind": "text",
          "position": 0,
          "created_at": "2026-12-11T00:00:00Z",
          "updated_at": "2026-12-11T00:00:00Z",
          "unread_count": 0,
          "muted": false,
          "my_permissions": 32767
        },
        {
          "id": "uuid",
          "server_id": "uuid",
          "name": "Lounge",
          "kind": "voice",
          "position": 1,
          "created_at": "2026-12-11T00:00:00Z",
          "updated_at": "2026-12-11T00:00:00Z",
          "unread_count": 0,
          "muted": false,
          "my_permissions": 32767
        }
      ]
    }
    ```

- **`GET /api/v1/servers`** (Yêu cầu JWT)
  - Lấy danh sách các server mà người dùng hiện tại đã tham gia, tự động lọc bỏ các kênh user không có quyền `VIEW_CHANNEL`, trả kèm `my_permissions` cho server và từng kênh, `unread_count` và `muted`.
  - Response `200 OK`: Mảng `ServerWithChannels[]` (cấu trúc phần tử như trên).

- **`GET /api/v1/servers/{id}/members`** (Yêu cầu JWT + là thành viên server)
  - Trả về danh sách thành viên trong server kèm vai trò (`role_ids`, `role_color`) và trạng thái kiểm duyệt (`timeout_until`, `server_muted`, `server_deafened`).
  - Response `200 OK`:
    ```json
    [
      {
        "user_id": "uuid",
        "username": "alice",
        "display_name": "Alice",
        "avatar_url": null,
        "role": "owner",
        "status": "online",
        "role_ids": ["uuid"],
        "role_color": "#e91e63",
        "timeout_until": null,
        "server_muted": false,
        "server_deafened": false
      }
    ]
    ```

- **`POST /api/v1/servers/{id}/channels`** (Yêu cầu JWT + quyền `MANAGE_CHANNELS`)
  - Request:
    ```json
    {
      "name": "random",
      "kind": "text"
    }
    ```
    (`kind` nhận `"text"` hoặc `"voice"`, mặc định `"text"`)
  - Response `201 Created`: Object `Channel`.

- **`POST /api/v1/servers/{id}/invites`** (Yêu cầu JWT + là thành viên server)
  - Request (có thể gửi body rỗng hoặc `{}`):
    ```json
    {
      "max_uses": 10,
      "expires_in_hours": 24
    }
    ```
  - Response `201 Created`:
    ```json
    {
      "code": "aB3kP9xQ",
      "server_id": "uuid",
      "creator_id": "uuid",
      "max_uses": 10,
      "uses": 0,
      "expires_at": "2026-12-12T00:00:00Z",
      "created_at": "2026-12-11T00:00:00Z"
    }
    ```

- **`POST /api/v1/invites/{code}/join`** (Yêu cầu JWT)
  - Kiểm tra hạn dùng (`expires_at`) và số lượt tối đa (`max_uses`). Nếu hợp lệ và user chưa là thành viên thì thêm vào `server_members` (`role: "member"`) và tăng `uses`.
  - Response `200 OK`: Object `ServerWithChannels`.

### 9.3. Tin nhắn & Voice Token

- **`GET /api/v1/channels/{id}/messages?limit=50`** (Yêu cầu JWT + là thành viên server)
  - Query params:
    - `limit` (tùy chọn, mặc định `50`, giới hạn `1..=100`)
    - `before` (tùy chọn, ISO-8601 timestamp để phân trang lùi về quá khứ)
  - Response `200 OK`: Mảng tin nhắn theo thứ tự thời gian tăng dần (cũ -> mới), kèm `reply_to`, trạng thái ghim và mảng `reactions`:
    ```json
    [
      {
        "id": "uuid",
        "channel_id": "uuid",
        "author_id": "uuid",
        "content": "Xin chào!",
        "edited_at": null,
        "created_at": "2026-12-11T00:00:00Z",
        "author": {
          "id": "uuid",
          "username": "alice",
          "display_name": "Alice",
          "avatar_url": null,
          "role_color": "#e91e63"
        },
        "reply_to": {
          "id": "uuid",
          "author_display_name": "Bob",
          "content": "Tin nhắn gốc"
        },
        "is_pinned": false,
        "pinned_at": null,
        "pinned_by": null,
        "reactions": [
          {
            "emoji": "👍",
            "count": 2,
            "me_reacted": true,
            "user_ids": ["uuid"]
          }
        ],
        "attachments": [
          {
            "id": "uuid",
            "message_id": "uuid",
            "uploader_id": "uuid",
            "filename": "screenshot.png",
            "content_type": "image/png",
            "size_bytes": 124560,
            "url": "https://your-project.supabase.co/storage/v1/object/public/attachments/uploads/...",
            "created_at": "2026-12-11T00:00:00Z"
          }
        ]
      }
    ]
    ```

- **`POST /api/v1/uploads`** (Yêu cầu JWT, tối đa 15MB)
  - Nhận `multipart/form-data` chứa field `file`, upload trực tiếp lên Supabase Storage theo đường dẫn `uploads/{user_id}/{uuid}_{filename}`, lưu bản ghi với `message_id = null`.
  - Response `201 Created`:
    ```json
    {
      "id": "uuid",
      "message_id": null,
      "uploader_id": "uuid",
      "filename": "screenshot.png",
      "content_type": "image/png",
      "size_bytes": 124560,
      "url": "https://your-project.supabase.co/storage/v1/object/public/attachments/uploads/...",
      "created_at": "2026-12-11T00:00:00Z"
    }
    ```

- **`GET /api/v1/channels/{id}/pins`** (Yêu cầu JWT + là thành viên server)
  - Lấy danh sách các tin nhắn đã ghim trong kênh (sắp theo `pinned_at DESC`).
  - Response `200 OK`: Mảng `MessageResponse[]`.

- **`PUT /api/v1/channels/{id}/pins/{message_id}`** (Yêu cầu JWT + là thành viên server)
  - Ghim tin nhắn và broadcast sự kiện `message_pin_update` qua WebSocket.
  - Response `200 OK`: Object `MessageResponse`.

- **`DELETE /api/v1/channels/{id}/pins/{message_id}`** (Yêu cầu JWT + là thành viên server)
  - Bỏ ghim tin nhắn và broadcast sự kiện `message_pin_update` qua WebSocket.
  - Response `200 OK`: Object `MessageResponse`.

- **`POST /api/v1/channels/{id}/read`** (Yêu cầu JWT + là thành viên server)
  - Đánh dấu đã đọc (`last_read_at = NOW()`).
  - Response `200 OK`:
    ```json
    {
      "channel_id": "uuid",
      "last_read_at": "2026-12-11T00:00:00Z",
      "muted": false
    }
    ```

- **`PATCH /api/v1/channels/{id}/notification`** (Yêu cầu JWT + là thành viên server)
  - Request:
    ```json
    {
      "muted": true
    }
    ```
  - Response `200 OK`: Object `ChannelReadStateResponse` như trên.

- **`POST /api/v1/channels/{id}/voice-token`** (Yêu cầu JWT + là thành viên server + channel phải có `kind = "voice"`)
  - Backend ký LiveKit Access Token (JWT HS256 bằng `LIVEKIT_API_SECRET`) với `iss = LIVEKIT_API_KEY`, `sub = user_id`, `name = display_name || username`, `nbf`, `exp` (6 giờ), và claim `video`:
    `{ "roomJoin": true, "room": "<channel_id>", "canPublish": true, "canSubscribe": true, "canPublishData": true }`.
  - Response `200 OK`:
    ```json
    {
      "token": "<livekit_jwt>",
      "url": "ws://localhost:7880"
    }
    ```

---

## 10. Đặc tả Giao thức WebSocket (`/ws?token=<jwt>`)

Kết nối tới `ws://<host>/ws?token=<jwt>`. Server kiểm tra JWT hợp lệ trước khi nâng cấp kết nối.

### 10.1. Sự kiện Client gửi lên Server (`ClientWsEvent`)

- **Gửi tin nhắn (`send_message`):** *(`reply_to_id` và `attachment_ids` là tùy chọn; `content` có thể rỗng nếu có ít nhất 1 `attachment_id`)*
  ```json
  {
    "type": "send_message",
    "channel_id": "uuid",
    "content": "Nội dung tin nhắn",
    "reply_to_id": "uuid",
    "attachment_ids": ["uuid"]
  }
  ```

- **Thả / gỡ cảm xúc (`toggle_reaction`):**
  ```json
  {
    "type": "toggle_reaction",
    "channel_id": "uuid",
    "message_id": "uuid",
    "emoji": "👍"
  }
  ```

- **Sửa tin nhắn (`edit_message`):** *(chỉ tác giả tin nhắn)*
  ```json
  {
    "type": "edit_message",
    "message_id": "uuid",
    "content": "Nội dung đã chỉnh sửa"
  }
  ```

- **Xóa tin nhắn (`delete_message`):** *(tác giả tin nhắn hoặc chủ server)*
  ```json
  {
    "type": "delete_message",
    "message_id": "uuid"
  }
  ```

- **Đang gõ phím (`typing`):**
  ```json
  {
    "type": "typing",
    "channel_id": "uuid"
  }
  ```

- **Tham gia phòng thoại (`voice_join`):** *(tự động rời phòng cũ nếu đang ở phòng khác)*
  ```json
  {
    "type": "voice_join",
    "channel_id": "uuid",
    "muted": false,
    "deafened": false
  }
  ```

- **Rời phòng thoại (`voice_leave`):**
  ```json
  {
    "type": "voice_leave"
  }
  ```

- **Cập nhật trạng thái mic/loa trong phòng thoại (`voice_state_change`):**
  ```json
  {
    "type": "voice_state_change",
    "muted": true,
    "deafened": false
  }
  ```

### 10.2. Sự kiện Server gửi về Client (`ServerWsEvent`)

- **Kết nối sẵn sàng (`ready`):** *(gửi riêng cho kết nối vừa mở)*
  ```json
  {
    "type": "ready",
    "user_id": "uuid",
    "username": "alice"
  }
  ```

- **Đồng bộ danh sách Voice Presence ban đầu (`voice_states_sync`):** *(gửi riêng ngay sau `ready` cho các server mà user tham gia)*
  ```json
  {
    "type": "voice_states_sync",
    "states": [
      {
        "server_id": "uuid",
        "channel_id": "uuid",
        "user_id": "uuid",
        "username": "alice",
        "display_name": "Alice",
        "avatar_url": null,
        "muted": false,
        "deafened": false
      }
    ]
  }
  ```

- **Cập nhật trạng thái phòng thoại (`voice_state_update`):** *(broadcast tới thành viên đang online của server; khi rời phòng hoặc mất kết nối thì `channel_id` và `state` là `null`)*
  ```json
  {
    "type": "voice_state_update",
    "server_id": "uuid",
    "channel_id": "uuid",
    "user_id": "uuid",
    "state": {
      "server_id": "uuid",
      "channel_id": "uuid",
      "user_id": "uuid",
      "username": "alice",
      "display_name": "Alice",
      "avatar_url": null,
      "muted": false,
      "deafened": false
    }
  }
  ```

- **Tin nhắn mới (`message_created`):** *(broadcast tới tất cả thành viên đang online của server)*
  ```json
  {
    "type": "message_created",
    "server_id": "uuid",
    "message": {
      "id": "uuid",
      "channel_id": "uuid",
      "author_id": "uuid",
      "content": "Nội dung tin nhắn",
      "edited_at": null,
      "created_at": "2026-12-11T00:00:00Z",
      "author": {
        "id": "uuid",
        "username": "alice",
        "display_name": "Alice",
        "avatar_url": null
      },
      "reply_to": {
        "id": "uuid",
        "author_display_name": "Bob",
        "content": "Tin nhắn gốc"
      },
      "is_pinned": false,
      "pinned_at": null,
      "pinned_by": null,
      "reactions": [],
      "attachments": []
    }
  }
  ```

- **Cập nhật ghim tin nhắn (`message_pin_update`):** *(broadcast tới thành viên đang online của server)*
  ```json
  {
    "type": "message_pin_update",
    "server_id": "uuid",
    "channel_id": "uuid",
    "message_id": "uuid",
    "is_pinned": true,
    "pinned_at": "2026-12-11T00:05:00Z",
    "pinned_by": "uuid",
    "message": { "...": "MessageResponse" }
  }
  ```

- **Cập nhật reaction (`reaction_update`):** *(gửi kèm `me_reacted` tương ứng cho từng thành viên đang online của server)*
  ```json
  {
    "type": "reaction_update",
    "server_id": "uuid",
    "channel_id": "uuid",
    "message_id": "uuid",
    "reactions": [
      {
        "emoji": "👍",
        "count": 2,
        "me_reacted": true,
        "user_ids": ["uuid"]
      }
    ]
  }
  ```

- **Tin nhắn được sửa (`message_updated`):** *(broadcast tới thành viên đang online của server)*
  ```json
  {
    "type": "message_updated",
    "server_id": "uuid",
    "message": {
      "id": "uuid",
      "channel_id": "uuid",
      "author_id": "uuid",
      "content": "Nội dung đã chỉnh sửa",
      "edited_at": "2026-12-11T00:01:00Z",
      "created_at": "2026-12-11T00:00:00Z",
      "author": {
        "id": "uuid",
        "username": "alice",
        "display_name": "Alice",
        "avatar_url": null
      }
    }
  }
  ```

- **Tin nhắn bị xóa (`message_deleted`):** *(broadcast tới thành viên đang online của server)*
  ```json
  {
    "type": "message_deleted",
    "server_id": "uuid",
    "channel_id": "uuid",
    "message_id": "uuid"
  }
  ```

- **Thông báo đang gõ phím (`typing`):** *(broadcast tới các thành viên khác đang online trong server)*
  ```json
  {
    "type": "typing",
    "server_id": "uuid",
    "channel_id": "uuid",
    "user_id": "uuid",
    "username": "alice"
  }
  ```

- **Lỗi xử lý sự kiện (`error`):** *(gửi riêng cho kết nối gửi lệnh lỗi)*
  ```json
  {
    "type": "error",
    "message": "Mô tả lỗi"
  }
  ```

- **Thành viên bị xóa khỏi server (`member_removed`):** *(broadcast tới server và user mục tiêu khi bị kick/ban)*
  ```json
  {
    "type": "member_removed",
    "server_id": "uuid",
    "user_id": "uuid",
    "action": "kick",
    "reason": "Vi phạm nội quy"
  }
  ```

- **Cập nhật thông tin role / kiểm duyệt thành viên (`member_updated`):** *(broadcast tới thành viên đang online của server)*
  ```json
  {
    "type": "member_updated",
    "server_id": "uuid",
    "user_id": "uuid",
    "role_ids": ["uuid"],
    "role_color": "#e91e63",
    "timeout_until": null,
    "server_muted": false,
    "server_deafened": false
  }
  ```

- **Hành động kiểm duyệt Voice (`voice_moderation_action`):** *(gửi tới user mục tiêu và broadcast tới server)*
  ```json
  {
    "type": "voice_moderation_action",
    "server_id": "uuid",
    "user_id": "uuid",
    "server_muted": true,
    "server_deafened": false,
    "move_to_channel_id": "uuid"
  }
  ```

- **Tạo kênh mới (`channel_created`):** *(broadcast tới thành viên đang online của server)*
  ```json
  {
    "type": "channel_created",
    "server_id": "uuid",
    "channel": {
      "id": "uuid",
      "server_id": "uuid",
      "name": "announcements",
      "kind": "text",
      "position": 2,
      "created_at": "2026-12-11T09:00:00Z",
      "updated_at": "2026-12-11T09:00:00Z"
    }
  }
  ```

- **Cập nhật phân quyền kênh (`channel_permissions_updated`):** *(broadcast tới thành viên đang online của server)*
  ```json
  {
    "type": "channel_permissions_updated",
    "server_id": "uuid",
    "channel_id": "uuid"
  }
  ```

- **Cập nhật danh sách vai trò (`roles_updated`):** *(broadcast tới thành viên đang online của server)*
  ```json
  {
    "type": "roles_updated",
    "server_id": "uuid"
  }
  ```

- **Cập nhật vai trò của thành viên (`member_roles_updated`):** *(broadcast tới thành viên đang online của server)*
  ```json
  {
    "type": "member_roles_updated",
    "server_id": "uuid",
    "user_id": "uuid",
    "role_ids": ["uuid"],
    "role_color": "#e91e63"
  }
  ```

- **Thành viên mới tham gia server (`member_joined`):** *(broadcast tới thành viên đang online của server)*
  ```json
  {
    "type": "member_joined",
    "server_id": "uuid",
    "member": {
      "user_id": "uuid",
      "username": "newuser",
      "display_name": "New User",
      "avatar_url": null,
      "role": "member",
      "status": "online",
      "role_ids": [],
      "role_color": null,
      "timeout_until": null,
      "server_muted": false,
      "server_deafened": false
    }
  }
  ```

- **Cập nhật hồ sơ người dùng (`user_profile_updated`):** *(broadcast tới tất cả thành viên chung server và chính user đó)*
  ```json
  {
    "type": "user_profile_updated",
    "user_id": "uuid",
    "display_name": "Tên mới",
    "avatar_url": "https://...",
    "status": "dnd"
  }
  ```

---

## 11. Hệ thống Role, Phân quyền Bitmask & Kiểm duyệt (Đợt 2C)

### 11.1. Bảng Cờ Quyền Bitmask (`i64`)

| Bit | Tên quyền | Giá trị | Ý nghĩa |
| --- | --- | --- | --- |
| `1 << 0` | `ADMINISTRATOR` | `1` | Toàn quyền trên server (bỏ qua ghi đè kênh) |
| `1 << 1` | `MANAGE_SERVER` | `2` | Quản lý thông tin server |
| `1 << 2` | `MANAGE_ROLES` | `4` | Tạo, sửa, xóa và gán role thấp hơn mình |
| `1 << 3` | `MANAGE_CHANNELS` | `8` | Tạo, sửa kênh và phân quyền kênh |
| `1 << 4` | `KICK_MEMBERS` | `16` | Đuổi thành viên có role thấp hơn |
| `1 << 5` | `BAN_MEMBERS` | `32` | Cấm / gỡ cấm thành viên có role thấp hơn |
| `1 << 6` | `TIMEOUT_MEMBERS` | `64` | Hạn chế (timeout) thành viên có role thấp hơn |
| `1 << 7` | `MANAGE_MESSAGES` | `128` | Ghim, bỏ ghim hoặc xóa tin nhắn người khác |
| `1 << 8` | `VIEW_CHANNEL` | `256` | Xem kênh và đọc tin nhắn |
| `1 << 9` | `SEND_MESSAGES` | `512` | Gửi tin nhắn văn bản |
| `1 << 10` | `ATTACH_FILES` | `1024` | Đính kèm ảnh/tệp khi gửi tin nhắn |
| `1 << 11` | `CONNECT_VOICE` | `2048` | Kết nối vào kênh thoại |
| `1 << 12` | `SPEAK_VOICE` | `4096` | Nói trong kênh thoại (`canPublish`) |
| `1 << 13` | `MUTE_MEMBERS` | `8192` | Tắt mic/loa cưỡng bức thành viên |
| `1 << 14` | `MOVE_MEMBERS` | `16384` | Di chuyển thành viên sang kênh thoại khác |

- Quyền mặc định của `@everyone`: `7936` (`VIEW_CHANNEL | SEND_MESSAGES | ATTACH_FILES | CONNECT_VOICE | SPEAK_VOICE`).

### 11.2. API Roles, Channel Overwrites & Moderation

- **Roles:**
  - `GET /api/v1/servers/{id}/roles` -> `Role[]` (`id`, `server_id`, `name`, `color`, `permissions`, `position`, `is_default`, `created_at`).
  - `POST /api/v1/servers/{id}/roles` (cần `MANAGE_ROLES`) -> body `{ name, color?, permissions?, position? }`.
  - `PATCH /api/v1/servers/{id}/roles/{role_id}` (cần `MANAGE_ROLES` + hierarchy) -> body `{ name?, color?, clear_color?, permissions?, position? }`.
  - `DELETE /api/v1/servers/{id}/roles/{role_id}` (cần `MANAGE_ROLES` + hierarchy; không cho xóa `@everyone`).
  - `PUT /api/v1/servers/{id}/members/{user_id}/roles` (cần `MANAGE_ROLES` + hierarchy) -> body `{ role_ids: string[] }`, trả `ServerMemberResponse` và broadcast `member_updated`.
- **Channel Overwrites:**
  - `GET /api/v1/channels/{id}/overwrites` -> `ChannelPermissionOverwrite[]` (`channel_id`, `role_id`, `allow_bits`, `deny_bits`).
  - `PUT /api/v1/channels/{id}/overwrites/{role_id}` (cần `MANAGE_CHANNELS` hoặc `MANAGE_ROLES`) -> body `{ allow_bits, deny_bits }`.
- **Moderation:**
  - `POST /api/v1/servers/{id}/members/{user_id}/kick` (cần `KICK_MEMBERS` + hierarchy) -> body tùy chọn `{ reason? }`, broadcast `member_removed`.
  - `GET /api/v1/servers/{id}/bans` (cần `BAN_MEMBERS`) -> `ServerBanResponse[]`.
  - `POST /api/v1/servers/{id}/bans/{user_id}` (cần `BAN_MEMBERS` + hierarchy) -> body tùy chọn `{ reason? }`, lưu `server_bans`, xóa khỏi server, broadcast `member_removed`.
  - `DELETE /api/v1/servers/{id}/bans/{user_id}` (cần `BAN_MEMBERS`) -> gỡ ban.
  - `PATCH /api/v1/servers/{id}/members/{user_id}/timeout` (cần `TIMEOUT_MEMBERS` + hierarchy) -> body `{ duration_seconds: number | null }` (`null` để gỡ timeout), broadcast `member_updated`.
  - `PATCH /api/v1/servers/{id}/members/{user_id}/voice-moderation` (cần `MUTE_MEMBERS` / `MOVE_MEMBERS` + hierarchy) -> body `{ server_muted?, server_deafened?, move_to_channel_id? }`, cập nhật DB + Voice Presence và broadcast `voice_moderation_action` + `member_updated`.

---

## 12. Soundboard phòng Voice (Đợt 3B)

### 12.1. Bảng `server_sounds` (`005_soundboard.sql`)
- `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `server_id UUID NOT NULL REFERENCES servers(id) ON DELETE CASCADE`
- `name VARCHAR(40) NOT NULL`
- `emoji VARCHAR(16) NOT NULL DEFAULT '🔊'`
- `audio_url TEXT NOT NULL`
- `uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL`
- `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- Index: `idx_server_sounds_server_id ON server_sounds (server_id, created_at ASC)`

### 12.2. REST API Soundboard
- `GET /api/v1/servers/{id}/sounds`: trả danh sách `ServerSound[]` của server (yêu cầu thành viên server).
- `POST /api/v1/servers/{id}/sounds`: nhận `multipart/form-data` gồm `name` (1–40 ký tự), `emoji` (tùy chọn, mặc định `"🔊"`), và `file` (`.mp3` / `.ogg` / `.wav`, tối đa `1MB`, giới hạn `24` âm thanh/server), tải lên Supabase Storage thư mục `sounds/{server_id}/...`, lưu DB và broadcast `soundboard_updated` qua WebSocket.
- `DELETE /api/v1/servers/{id}/sounds/{sound_id}`: cho phép người tải lên (`uploaded_by`) hoặc Chủ server / `ADMINISTRATOR` / `MANAGE_SERVER` xóa, sau đó broadcast `soundboard_updated`.

### 12.3. Sự kiện WebSocket Soundboard
- **Client -> Server (`play_sound`):**
  ```json
  {
    "type": "play_sound",
    "server_id": "uuid",
    "channel_id": "uuid",
    "sound_id": "uuid"
  }
  ```
  *(Kiểm tra user đang ở trong phòng Voice `channel_id`, không bị timeout/server_muted và có quyền `SPEAK_VOICE`; áp dụng cooldown `1.5s/người`.)*
- **Server -> Client (`soundboard_updated`):** *(broadcast tới thành viên server)*
  ```json
  {
    "type": "soundboard_updated",
    "server_id": "uuid"
  }
  ```
- **Server -> Client (`sound_played`):** *(broadcast tới toàn bộ người đang ở trong phòng Voice `channel_id`)*
  ```json
  {
    "type": "sound_played",
    "server_id": "uuid",
    "channel_id": "uuid",
    "sound_id": "uuid",
    "name": "Airhorn",
    "emoji": "📯",
    "audio_url": "https://...",
    "triggered_by_user_id": "uuid",
    "triggered_by_name": "Admin"
  }
  ```

---

## 13. Đăng ký OTP Email, Mã mời thông minh 100 giờ & Phân quyền mở rộng (Đợt 9A)

### 13.1. Xác thực Đăng ký tài khoản qua OTP Email (Google Apps Script Webhook)
- **Biến môi trường:** `MAIL_WEBHOOK_URL`, `MAIL_WEBHOOK_SECRET`, `MAIL_SENDER_NAME` (mặc định `Zephord`), `APP_ENV` (`development` / `production`). Nếu thiếu `MAIL_WEBHOOK_URL` ở môi trường dev, mã OTP 6 chữ số được log ra stdout; ở production (`APP_ENV=production` hoặc `RENDER`) sẽ trả `503`. Khi gọi webhook thất bại hoặc trả `"ok": false`, backend trả `502 Bad Gateway`.
- **Phiên chờ trong RAM:** `pending_registrations` (`Arc<RwLock<HashMap<String, PendingRegistration>>>` theo email lowercase), TTL `300s`, tối đa `5` lần nhập sai, cooldown gửi lại `45s`.
- **Endpoints:**
  - `POST /api/v1/auth/register`: đã khóa (trả `400`), bắt buộc qua quy trình OTP.
  - `POST /api/v1/auth/register/request-otp`: nhận `{ username, email, password, display_name? }`, kiểm tra hợp lệ + kiểm tra trùng trong DB -> gửi email OTP 6 số qua Google Apps Script Webhook (`{ secret, to, subject, senderName, text, html }`) -> `{ message, expires_in: 300, resend_after: 45 }`.
  - `POST /api/v1/auth/register/verify-otp`: nhận `{ email, code }` -> kiểm tra đúng OTP, còn hạn, <= 5 lần sai -> INSERT bảng `users` -> cấp JWT (`201 Created`, giống `/api/v1/auth/login`).
  - `POST /api/v1/auth/register/resend-otp`: nhận `{ email }` -> kiểm tra cooldown `45s` -> sinh OTP mới, gia hạn `300s`, gửi lại email.

### 13.2. Mã mời Máy chủ thông minh (mốc 100 giờ)
- `GET` và `POST /api/v1/servers/{id}/invites` (yêu cầu quyền `CREATE_INVITE` và không bị timeout):
  - Nếu `NOW() - servers.created_at < 100 giờ`: trả về mã mời 24 giờ đang còn hiệu lực (chỉ sinh mới khi chưa có hoặc đã hết hạn) kèm `is_permanent: false`, `expires_at`, `hours_until_permanent`.
  - Nếu `NOW() - servers.created_at >= 100 giờ`: trả về đúng 1 mã mời vĩnh viễn cố định (`expires_at = NULL`, `max_uses = NULL`, `is_permanent: true`, `hours_until_permanent: 0`).

### 13.3. Vai trò mở rộng (`006_roles_permissions_ext.sql`) & Bitmask đầy đủ (`0..22`)
- **Bảng `roles`:** thêm cột `hoist BOOLEAN NOT NULL DEFAULT FALSE`, mặc định cột `color = '#99AAB5'`.
- **Sắp xếp lại hàng loạt vai trò:** `PATCH /api/v1/servers/{id}/roles/reorder` (yêu cầu `MANAGE_ROLES` + kiểm tra thứ bậc) -> body `{ role_ids: string[] }`, cập nhật thứ bậc giảm dần trong 1 query `UNNEST`, luôn giữ `@everyone` ở `position = 0`, broadcast `roles_updated` và trả `Role[]`.
- **Các bit quyền bổ sung (`15..22`) bên cạnh `0..14`:**
  - `1 << 15` (`32768`): `CREATE_INVITE` — Xem / chia sẻ mã mời máy chủ
  - `1 << 16` (`65536`): `MANAGE_SOUNDBOARD` — Thêm / xóa âm thanh Soundboard máy chủ
  - `1 << 17` (`131072`): `ADD_REACTIONS` — Thả cảm xúc vào tin nhắn
  - `1 << 18` (`262144`): `READ_MESSAGE_HISTORY` — Đọc lịch sử tin nhắn & tin đã ghim
  - `1 << 19` (`524288`): `MENTION_EVERYONE` — Nhắc đến `@everyone` / `@here`
  - `1 << 20` (`1048576`): `STREAM_VIDEO` — Bật Camera & Chia sẻ màn hình
  - `1 << 21` (`2097152`): `USE_SOUNDBOARD` — Phát Soundboard trong phòng thoại
  - `1 << 22` (`4194304`): `DEAFEN_MEMBERS` — Tắt loa thành viên (`Server Deafen`)
- Quyền mặc định mới của `@everyone`: `4038400` (`VIEW_CHANNEL | CREATE_INVITE | SEND_MESSAGES | ATTACH_FILES | ADD_REACTIONS | READ_MESSAGE_HISTORY | MENTION_EVERYONE | CONNECT_VOICE | SPEAK_VOICE | STREAM_VIDEO | USE_SOUNDBOARD`).





---

## 14. Native Screen Publisher Token (Đợt 11A)
- `POST /api/v1/voice/screen-token` (yêu cầu JWT, body `{ "channel_id": "uuid" }`):
  - Kiểm tra thành viên máy chủ, kênh loại `voice`, quyền `VIEW_CHANNEL` + `CONNECT_VOICE` + `STREAM_VIDEO`, không bị timeout hoặc `server_muted`.
  - Cấp LiveKit JWT phụ gắn với `sub = "<user_id>__screen"`, `metadata = {"isScreenPublisher": true, "ownerUserId": "<user_id>"}`, `video: { roomJoin: true, room: channel_id, canPublish: true, canPublishSources: ["screen_share", "screen_share_audio"], canSubscribe: false, canPublishData: false }` và trả về `{ token, url }`.
