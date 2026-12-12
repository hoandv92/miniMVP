# 0016 — Watermark removal: TypeScript in host_bridge with a zlib PNG codec
- **Date:** 2026-12-12
- **Status:** `ACCEPTED` (Bắp Đại Ca chọn phương án A và chấp nhận bỏ khối C2PA ở ảnh đã sửa, 2026-12-12)

## Context
`WMK` cần đọc điểm ảnh PNG, sửa một ô 172×172 (hoặc 97×97) ở góc, rồi ghi lại. `host_bridge` hiện chỉ đọc kích thước PNG ở đầu file (`readImageSize`), chưa giải nén điểm ảnh; phụ thuộc runtime chỉ có `playwright-core`, `zod`. Đo trên ảnh Flow thật (`H0422` bộ 02, 2048×2048, 5,4 MB, 2026-12-12): PNG **RGB 8-bit, không xen kẽ**, khối `IHDR, sBIT, zTXt, caBX, IDAT, IEND`. `caBX` là hộp C2PA (JUMBF). Giải nén `zlib` 86 ms; nén lại 1088 ms (mức 6, 5,3 MB) hoặc 254 ms (mức 1, 5,9 MB). Chưa tính thời gian bỏ/ghép bộ lọc dòng.

## Options considered
| Option | Pros | Cons |
| --- | --- | --- |
| A. TypeScript, tự đọc/ghi PNG bằng `node:zlib` | Không thêm phụ thuộc; một tiến trình; ảnh Flow đúng loại đơn giản; kiểm soát hoàn toàn khối nào giữ | Tự viết bộ lọc dòng (5 loại) và CRC, phải test kỹ; chỉ hỗ trợ 8-bit không xen kẽ (loại khác giữ gốc, gắn cờ `unsupported_format`) |
| B. TypeScript + `pngjs` | Đọc/ghi mọi loại PNG phổ biến | Thêm một phụ thuộc; chậm hơn zlib thuần ở ảnh lớn; vẫn không giữ khối lạ |
| C. `sharp` hoặc Python (Pillow) | Nhanh, đủ tính năng | Gói native nặng hoặc thêm tiến trình thứ hai; trái ý "tránh Python" và "không thêm thư viện ảnh" |

## Decision
**Chọn A.** Lý do quyết định: ảnh Flow thật là loại PNG đơn giản nhất, nên một bộ đọc/ghi nhỏ có test đủ phủ, và không thêm phụ thuộc nào. Thời gian ước tính mỗi ảnh 2048 khoảng 1,3–1,6 s ở mức nén 6 (dưới ngưỡng 2 s của `WMK-10`); nếu vượt thì dùng mức nén 1 (nhanh gấp 4, file lớn hơn khoảng 10%).

**Khối phụ khi ghi lại (đã được Bắp Đại Ca chấp nhận):** ảnh sau khi sửa chỉ giữ `IHDR`, `IDAT`, `IEND`; **bỏ `sBIT`, `zTXt` và `caBX` (C2PA)**. Không sao chép nguyên khối `caBX` sang ảnh đã sửa vì chữ ký C2PA gắn với điểm ảnh gốc: giữ lại sẽ thành bằng chứng sai lệch. Ảnh không sửa (`clean`, `uncertain`…) giữ nguyên từng byte, kể cả C2PA. Bản gốc có C2PA nằm ở `original\`. SynthID nằm trong điểm ảnh, không bị tránh hay xoá có chủ đích.

## Consequences
Dễ hơn: không thêm phụ thuộc, toàn bộ logic ở `host_bridge`. Khó hơn: phải test bộ lọc dòng, CRC và các PNG hỏng (Task 2). Nên xem lại nếu Flow đổi sang PNG 16-bit hoặc bảng màu (hiện trả `unsupported_format`), hoặc nếu thời gian xử lý vượt 2 s một ảnh. Nếu chọn B hoặc C thì Task 2 của plan đổi theo.
