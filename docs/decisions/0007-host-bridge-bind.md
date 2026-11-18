# 0007 — host_bridge bind 127.0.0.1, n8n gọi qua host.docker.internal
- **Date:** 2026-11-18
- **Status:** `ACCEPTED`

## Context
n8n chạy trong Docker, host_bridge chạy trên Windows. Hợp đồng `host_bridge_api.md` yêu cầu P0 kiểm xem container có tới được địa chỉ bind mặc định `127.0.0.1` không; nếu không tới được thì phải mở bind rộng hơn và thêm luật tường lửa.

## Kết quả kiểm (P0 Task 5)
Máy dùng Docker Desktop 29.9.3, chạy trên nhân WSL2 `6.18.58.1-microsoft-standard-WSL2`. host_bridge nghe ở `127.0.0.1:8790`.
- Từ container `camflow-n8n-1`, gọi `GET http://host.docker.internal:8790/health` → `200 {"ok":true,...}`.
- Từ container, gọi `POST /files/intake` không có secret → `401 UNAUTHORIZED`.
- `netstat` chỉ thấy `127.0.0.1:8790 LISTENING`. Gọi qua IP không phải loopback của máy (`172.26.208.1`, card vEthernet của WSL) thì không kết nối được.

## Options considered
| Option | Pros | Cons |
| --- | --- | --- |
| A. Giữ `127.0.0.1` | Không cổng nào mở ra mạng; không cần luật tường lửa | Phụ thuộc Docker Desktop tiếp tục chuyển `host.docker.internal` về loopback của Windows |
| B. Bind card mạng Docker/WSL hoặc `0.0.0.0`, kèm luật tường lửa | Không phụ thuộc cách Docker Desktop chuyển tiếp | Mở thêm bề mặt tấn công; dải IP của WSL đổi sau mỗi lần khởi động lại; phải bảo trì luật tường lửa |

## Decision
A. Container đã gọi được qua loopback, nên không cần mở thêm cổng nào. Không tạo `infra/windows/firewall.ps1`.

## Consequences
- `host_bridge/src/config.ts` chỉ nhận `HOST_BRIDGE_BIND` là địa chỉ loopback (`127.x.x.x` hoặc `::1`). Muốn chuyển sang phương án B thì cần một quyết định mới và sửa code.
- `infra/docker-compose.yml` giữ `extra_hosts: host.docker.internal:host-gateway`.
- Nếu sau này đổi sang Docker Engine chạy thẳng trong WSL, bỏ Docker Desktop, hoặc nâng cấp mà container không tới được `/health` nữa, thì kiểm lại và cân nhắc phương án B.
- Workflow n8n luôn gọi `http://host.docker.internal:<HOST_BRIDGE_PORT>`.
