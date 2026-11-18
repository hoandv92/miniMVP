-- =====================================================================
-- Migration 0001: baseline
-- Hàm dùng chung cho mọi bảng. Bảng nghiệp vụ đầu tiên đi ở migration 0002
-- (tạo bằng: python .hooks/kit.py db new <ten_ngan>).
-- Không viết BEGIN/COMMIT: trình chạy migration tự bọc giao dịch.
-- =====================================================================

-- Tự cập nhật cột updated_at mỗi lần sửa dòng.
-- Bảng nào có updated_at phải gắn trigger này (db check soát).
CREATE FUNCTION trg_set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- Chặn xóa dòng ở bảng nghiệp vụ: "thùng rác" là trạng thái, không phải DELETE.
-- Gắn: CREATE TRIGGER <bảng>_forbid_delete BEFORE DELETE ON <bảng>
--        FOR EACH ROW EXECUTE FUNCTION trg_forbid_delete();
CREATE FUNCTION trg_forbid_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Không được xóa dòng trong bảng %: dùng trạng thái thay cho xóa', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END $$;

-- Chặn sửa các cột là bản chụp bất biến. Tên cột truyền qua tham số trigger:
--   CREATE TRIGGER <bảng>_protect BEFORE UPDATE ON <bảng>
--     FOR EACH ROW EXECUTE FUNCTION trg_protect_columns('cot_a', 'cot_b');
CREATE FUNCTION trg_protect_columns() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  o jsonb := to_jsonb(OLD);
  n jsonb := to_jsonb(NEW);
  col text;
BEGIN
  FOR i IN 0 .. TG_NARGS - 1 LOOP
    col := TG_ARGV[i];
    IF (o -> col) IS DISTINCT FROM (n -> col) THEN
      RAISE EXCEPTION 'Cột %.% là bản chụp bất biến, không được sửa', TG_TABLE_NAME, col
        USING ERRCODE = 'restrict_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
