-- Phép thử ràng buộc: chạy một luồng đúng bằng dữ liệu giả, rồi thử các thao tác SAI
-- và đòi database phải chặn. Chạy bằng: python .hooks/kit.py db check
-- Toàn bộ nằm trong một giao dịch và ROLLBACK ở cuối: không để lại dữ liệu.
-- File này được bảo vệ: sửa cần Bắp Đại Ca đồng ý. Không sửa phép thử để code qua.

BEGIN;

-- Hàm phụ: chạy một câu lệnh và đòi nó phải bị chặn.
CREATE FUNCTION pg_temp.must_fail(label text, stmt text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE stmt;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'ĐẠT  (đã chặn) %  ->  %', label, SQLERRM;
    RETURN;
  END;
  RAISE EXCEPTION 'HỎNG: thao tác sai không bị chặn: %', label;
END $$;

-- ---------- Luồng đúng ----------
-- Thêm dữ liệu giả đi hết một luồng nghiệp vụ chính ở đây, rồi xác nhận:
-- DO $$ BEGIN RAISE NOTICE 'ĐẠT  luồng đúng chạy trọn'; END $$;

-- ---------- Các thao tác sai phải bị chặn ----------
-- Mỗi ràng buộc mới có ít nhất một dòng như sau:
-- SELECT pg_temp.must_fail('Mô tả thao tác sai',
--   $$INSERT INTO ... $$);

ROLLBACK;
