# Zephord E2E Runner (`v0.4.0`)

Bộ kiểm thử tự động End-to-End siêu nhẹ (**0 dependency**, dùng trực tiếp `fetch` và `WebSocket` gốc của Node.js >= 22) kiểm chứng song song 2 tài khoản (`User A` & `User B`) trên REST API và WebSocket thời gian thực.

## 1. Thiết lập cấu hình

1. Sao chép file mẫu sang `.env.test.local` (file này đã được khóa chặt trong `.gitignore` gốc):
   ```powershell
   Copy-Item scripts/e2e/.env.test.example scripts/e2e/.env.test.local
   ```
2. Mở `scripts/e2e/.env.test.local` và điền thông tin 2 tài khoản test:
   - `ZEPHORD_API_BASE`: Mặc định `https://zephord.onrender.com` (hoặc `http://127.0.0.1:3000` khi chạy backend local).
   - `USER_A_EMAIL` (hoặc `USER_A_IDENTIFIER`) & `USER_A_PASSWORD`.
   - `USER_B_EMAIL` (hoặc `USER_B_IDENTIFIER`) & `USER_B_PASSWORD`.
   - *Lưu ý:* Hãy kết bạn sẵn giữa `User A` và `User B` để chạy đầy đủ **Suite 3** và **Suite 4** (nếu chưa kết bạn, script sẽ cảnh báo rõ ràng và bỏ qua nhánh DM để không tạo kênh DM ngoài ý muốn).

## 2. Chạy kiểm thử

Từ thư mục gốc `D:\Zephord`:

```powershell
node scripts/e2e/run.mjs
```

- **Exit code `0`**: 100% kịch bản `PASS` (hoặc có cảnh báo `WARN/SKIP` hợp lệ).
- **Exit code `1`**: Có bất kỳ kịch bản nào `FAIL` hoặc thiếu cấu hình `.env.test.local`.

## 3. Phạm vi kiểm chứng (`v0.4.0`)

| Suite | Nội dung kiểm chứng |
| --- | --- |
| **Suite 1** | Tạo/đổi tên/xóa danh mục kênh, kéo-thả `PUT /channels/reorder`, đồng bộ WS và **chống rò rỉ UUID kênh riêng tư** sang `User B`. |
| **Suite 2** | Phân trang lịch sử sâu `?around=` & `?after=`, kiểm tra thứ tự thời gian tăng dần, chặn `400` khi gửi đa cursor và chặn `404` chống IDOR chéo kênh. |
| **Suite 3** | Ghim / bỏ ghim tin nhắn DM, đồng bộ WS `dm_message_pin_update` (`is_pinned: true/false`) và đối chiếu `GET /dms/{id}/pins`. |
| **Suite 4** | Lịch sử cuộc gọi DM (`decline` & `end` khi đang `ringing`), bắn song song `Promise.all` chống ghi trùng thẻ `call`, chặn `400` khi sửa/ghim thẻ `call`, ẩn thẻ `call` khỏi tìm kiếm `author_id`. |
| **Suite 5** | Cập nhật nhanh trạng thái (`dnd`, `offline` + `custom_status_text`), đồng bộ WS `user_profile_updated` và khôi phục trạng thái gốc. |

## 4. Cơ chế tự dọn dẹp (`finally`)

Khối `try ... finally` trong `run.mjs` luôn đảm bảo:
- Kết thúc cuộc gọi DM test nếu bị ngắt giữa chừng.
- Xóa toàn bộ tin nhắn và thẻ lịch sử cuộc gọi test do `User A` tạo trong DM.
- Khôi phục nguyên vẹn trạng thái & `custom_status_text` ban đầu của `User A`.
- Xóa sạch server test tạm và đóng cả 2 kết nối WebSocket.

## 5. Mở rộng cho các phiên bản tiếp theo

Thêm file kịch bản mới tại `scripts/e2e/suites/v050.mjs` nhận `{ userA, userB, reporter, cleanupCtx }` và gọi nối tiếp trong `scripts/e2e/run.mjs`.
