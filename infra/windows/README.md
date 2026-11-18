# Tự chạy host_bridge khi đăng nhập Windows

`install-autostart.ps1` đăng ký Scheduled Task `camflow_host_bridge` cho tài khoản Windows hiện tại. Khi Bắp Đại Ca đăng nhập, task chạy `run-host-bridge.ps1`. Script này chạy host_bridge trong vòng lặp: nếu tiến trình thoát, nó chờ rồi chạy lại (lùi bước 5s, 10s, 20s, tối đa 60s; reset khi chạy ổn định ≥ 5 phút). Task cũng tự thử lại 3 lần, mỗi lần cách 1 phút, nếu không khởi động được.

Task chạy đúng phiên desktop của Bắp Đại Ca, không cần quyền admin, vì module Flow cần Chrome hiển thị trên màn hình.

## Cài đặt

Chạy từ thư mục gốc repo, bằng PowerShell thường:

```powershell
.\infra\windows\install-autostart.ps1 -StartNow
```

- Chạy lại lệnh này không sao: task cũ được ghi đè.
- Bỏ `-StartNow` nếu chỉ muốn đăng ký, lần sau đăng nhập mới chạy.

## Gỡ cài đặt

```powershell
.\infra\windows\install-autostart.ps1 -Uninstall
```

Lệnh này không tắt tiến trình host_bridge đang chạy. Cần tắt thủ công nếu muốn dừng hẳn.

## Kiểm tra

- Xem task: `Get-ScheduledTask camflow_host_bridge`
- Mở `http://127.0.0.1:8790/health` trên trình duyệt. Kết quả đúng có `"ok":true`.
- Xem log: `<LogDir>\host_bridge-service.log`. Mặc định là `D:\camflow\logs\host_bridge-service.log`.

Tham số `-LogDir` của `run-host-bridge.ps1` mặc định là `D:\camflow\logs`. Giá trị này phải khớp với `CAMFLOW_DATA_ROOT` trong `.env`, thư mục con `logs`. Script không tự đọc `.env`. Nếu đổi `CAMFLOW_DATA_ROOT`, cần đổi `-LogDir` tương ứng trong action của task, hoặc cài lại task.

## Xác minh ENV-2 (Bắp Đại Ca làm)

1. Đăng xuất Windows, đăng nhập lại. Trong vòng 1 phút, `http://127.0.0.1:8790/health` phải trả `ok`.
2. Khởi động lại máy. Sau khi đăng nhập, `http://127.0.0.1:8790/health` phải trả `ok`.

## Khởi động lại host_bridge sau khi đổi code

`Stop-ScheduledTask` chỉ dừng tiến trình bao ngoài (wrapper), còn tiến trình `node` con có thể vẫn sống và giữ cổng 8790. Khi đó bản mới báo `EADDRINUSE`, còn bản cũ tiếp tục phục vụ với code cũ (ví dụ route mới trả 404). Cách đúng, chạy trong PowerShell:

```powershell
Stop-ScheduledTask camflow_host_bridge
$p = (Get-NetTCPConnection -LocalPort 8790 -State Listen -ErrorAction SilentlyContinue).OwningProcess
if ($p) { Stop-Process -Id $p -Force }
Start-ScheduledTask camflow_host_bridge
```

Sau 10 giây, mở http://127.0.0.1:8790/health. Hoặc đăng xuất rồi đăng nhập Windows lại.
