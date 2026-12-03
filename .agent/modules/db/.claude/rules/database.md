# Quy tắc database (module db của SuperKit)

File này áp dụng cho mọi việc đụng tới cấu trúc hoặc dữ liệu database. Khi một quy tắc dưới đây cản việc đang làm, dừng lại và hỏi Bắp Đại Ca; không tìm đường vòng. Dự án được sửa file này cho hợp với mình (cần Bắp Đại Ca đồng ý).

## Nguồn sự thật

- Cấu trúc database nằm ở `db/migrations/NNNN_*.sql`. Database thật chỉ đổi khi một migration được áp bằng `python .hooks/kit.py db migrate` (việc của Bắp Đại Ca).
- Ý đồ thiết kế nằm ở `db/SCHEMA_MAP.md`: thông tin nào thuộc bảng nào. Đọc file đó trước khi viết SQL.
- Code ứng dụng không tạo, sửa hay xóa bảng: không `create_all()`, không `synchronize: true`, không `CREATE TABLE IF NOT EXISTS` lúc khởi động, không `ALTER TABLE` trong code. Không dùng công cụ migration của ORM (Prisma, Alembic, Django, Drizzle…) song song với module này.

## Khi cần lưu một thông tin mới

Thêm cột vào bảng đang mở là lối tắt, không phải mặc định. Trả lời năm câu sau trong chat trước, rồi ghi vào đầu file migration:

1. Thông tin này mô tả thực thể nào? Nó thuộc bảng của thực thể đó, kể cả khi đó không phải bảng đang sửa.
2. Một dòng có thể có nhiều giá trị này không? Có thì là bảng con.
3. Có kiểu đánh số (`anh_1`, `anh_2`) hoặc lặp nhóm cột không? Có thì là bảng con.
4. Giá trị có đổi theo một ngữ cảnh khác (khách hàng, kênh, thị trường, thời điểm) không? Có thì nó thuộc bảng của ngữ cảnh đó, hoặc là cột bản chụp có ghi chú.
5. Ràng buộc nào đi kèm (NOT NULL, CHECK, UNIQUE, khóa ngoại), và phép thử "thao tác sai phải bị chặn" nào được thêm vào `db/tests/constraints.sql`?

Nhiều trường hợp không cần đổi cấu trúc: một lựa chọn mới là **dòng mới** trong bảng cấu hình; một tham số là một dòng trong bảng cấu hình; thuộc tính chỉ để hiển thị có thể vào cột `jsonb` đã có.

## Dấu hiệu bảng phẳng: thấy thì dừng

- Cột đánh số hoặc lặp theo nhóm.
- Cột chỉ có nghĩa với một phần các dòng, còn lại để NULL.
- Cột mang tên một thực thể khác (`orders.customer_email` thay vì khóa ngoại tới `customers`).
- Bảng vượt ngưỡng cột trong `db/dbcheck.json` (mặc định 30).
- Cột JSON chứa thứ cần lọc, nối hoặc ràng buộc.
- Chép cùng một giá trị sang hai bảng để đỡ nối. Ngoại lệ duy nhất: bản chụp có chủ đích, ghi rõ trong chú thích cột.

## Quy trình đổi cấu trúc (`/bap-schema`)

1. Đọc `db/SCHEMA_MAP.md` và các migration liên quan.
2. `python .hooks/kit.py db new <ten_ngan>`. Không tự tạo file migration.
3. Trả lời đủ năm câu ở đầu file, viết SQL. Không `BEGIN`/`COMMIT`.
4. Cập nhật `db/SCHEMA_MAP.md`; thêm phép thử vào `db/tests/constraints.sql` (file bảo vệ).
5. `python .hooks/kit.py db check` cho tới khi đạt. Không nới phép thử.
6. Gọi agent `database-reviewer`; sửa theo kết luận.
7. Trình Bắp Đại Ca: thêm gì, thuộc bảng nào và vì sao, phương án đã loại, thao tác phá nếu có.

## Quy tắc thiết kế mặc định

1. Khóa chính `id bigint GENERATED ALWAYS AS IDENTITY`. Bảng khác nối bằng khóa ngoại, không bằng chuỗi mã nghiệp vụ.
2. Tiền là cặp `*_amount numeric(...)` + `*_currency` (hoặc số nguyên đơn vị nhỏ nhất); không dùng số thực.
3. Thời gian là `timestamptz`, lưu UTC.
4. Chuỗi dùng `text`; tập giá trị cố định dùng `text` + `CHECK (... IN (...))`, không dùng ENUM.
5. Bảng nghiệp vụ không xóa dòng: dùng cột trạng thái/thời điểm và trigger `trg_forbid_delete`.
6. Giá trị tại thời điểm giao dịch được chụp vào cột riêng; bản chụp không sửa được (`trg_protect_columns`).
7. Hành động ra hệ thống bên ngoài ghi trước một dòng có khóa chống trùng (`idempotency_key UNIQUE`).
8. Dữ liệu cần lọc, nối, ràng buộc là cột thường; dữ liệu linh hoạt chỉ để đọc là `jsonb`.
9. Mỗi bảng có `COMMENT ON TABLE`. Bảng có `updated_at` gắn trigger `trg_set_updated_at`.
10. "Chỉ một dòng hiện hành" dùng chỉ mục duy nhất có điều kiện, không dùng code để giữ.

## Viết code đọc ghi database

- Ghi nhiều bảng trong một việc thì gói trong một giao dịch.
- Không `SELECT *` trong code ứng dụng. Không nối chuỗi để tạo SQL; dùng tham số.
- Ứng dụng kết nối bằng vai trò `<app>_app` (`DATABASE_URL`). Không dùng, không đọc, không in `DB_MIGRATE_URL`.

## Điều cấm

- Gỡ hoặc nới ràng buộc, trigger, chỉ mục duy nhất để code chạy được.
- Sửa `db/tests/` để phép thử qua.
- Sửa migration đã khóa (`db/migrations/locked.json`) hoặc đã áp. Sai thì viết migration mới.
- `TRUNCATE`, `DISABLE TRIGGER`, `session_replication_role`.
- Chạy SQL đổi cấu trúc qua `psql`, script rời hoặc dòng lệnh.
