# n8n trong Docker

n8n chạy bằng Docker theo quyết định 0001. Image được ghim cố định ở `n8nio/n8n:3.2.2`, kèm digest. Ngày 2026-11-18, nhánh 3.x chưa có bản ổn định nên Bắp Đại Ca chọn bản 3.2.2.

## Chuẩn bị (một lần, Bắp Đại Ca làm)

1. Điền `.env` ở thư mục gốc repo theo M2 (cần dòng `CAMFLOW_DATA_ROOT=D:\camflow`). Thư mục này phải tồn tại.
2. Chép `infra/n8n.env.example` thành `infra/n8n.env`.
3. Tạo khóa mã hóa bằng lệnh PowerShell dưới đây, rồi dán kết quả vào dòng `N8N_ENCRYPTION_KEY=`:
   ```powershell
   $bytes = New-Object byte[] 32; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes); -join ($bytes | ForEach-Object { '{0:x2}' -f $_ })
   ```
4. Cất khóa này vào trình quản lý mật khẩu. Mất khóa thì phải nhập lại toàn bộ credential. Đổi khóa sau lần chạy đầu thì n8n không đọc được credential cũ.

## Chạy

Chạy các lệnh từ thư mục gốc repo.

```bash
docker compose --env-file .env --env-file infra/n8n.env -f infra/docker-compose.yml up -d
```

- Mở `http://localhost:5678`. Lần đầu, tạo tài khoản chủ với mật khẩu mạnh (M2b).
- Dừng n8n: thay `up -d` bằng `down`. **Không** thêm `-v`, vì cờ này xóa volume `camflow_n8n_data` chứa workflow, credential và tài khoản.
- Xem log: thay `up -d` bằng `logs -f n8n`.

## Cấu hình đang dùng và lý do

| Mục | Giá trị | Lý do |
| --- | --- | --- |
| Cổng | `127.0.0.1:5678` | Chỉ máy này truy cập được, không mở ra Internet |
| Múi giờ | `GENERIC_TIMEZONE` và `TZ` = `Asia/Phnom_Penh` | Lịch đăng bài và chạy camp tính theo giờ Campuchia |
| Thư mục dữ liệu | `CAMFLOW_DATA_ROOT` gắn vào `/data` | n8n và host_bridge trao đổi đường dẫn tương đối dưới cùng một gốc |
| Giới hạn file | `N8N_RESTRICT_FILE_ACCESS_TO=/data` | Node đọc/ghi file chỉ chạm được `/data` |
| Node bị tắt | `NODES_EXCLUDE` = Execute Command, Local File Trigger | Đúng mặc định của n8n, ghi rõ ra để không bị bật nhầm |
| Dữ liệu n8n | volume `n8n_data` → `/home/node/.n8n` | Workflow, credential, SQLite nằm ngoài container |
| `host.docker.internal` | `host-gateway` | Để container gọi được host_bridge trên Windows (Task 5 kiểm) |

## Nâng cấp

Khi n8n 3.x có bản ổn định, sửa dòng `image` sang tag và digest mới, chạy lại lệnh `up -d`, rồi ghi lại vào `docs/decisions/`. Trước khi nâng cấp, sao lưu volume.
