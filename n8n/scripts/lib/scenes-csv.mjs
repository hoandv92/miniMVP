// Pure CSV parser for sop/scenes_seed.csv (handles quoted fields containing commas).
// Converts categories ("kitchen;home_living") into a JSON array string ('["kitchen","home_living"]').

const EXPECTED_HEADER = ["scene_id", "description_vi", "description_en", "categories", "active"];

function splitCsvLine(line) {
  const fields = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      fields.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

export function parseScenesCsv(csvText) {
  const clean = String(csvText).replace(/^\uFEFF/, "");
  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "");
  if (lines.length < 2) {
    throw new Error("scenes_seed.csv trống hoặc thiếu dòng dữ liệu.");
  }
  const header = splitCsvLine(lines[0]).map((h) => h.trim());
  if (header.join(",") !== EXPECTED_HEADER.join(",")) {
    throw new Error(`Tiêu đề scenes_seed.csv không khớp: nhận "${header.join(",")}", cần "${EXPECTED_HEADER.join(",")}".`);
  }

  const rows = [];
  const seen = new Set();
  for (let idx = 1; idx < lines.length; idx++) {
    const cols = splitCsvLine(lines[idx]);
    if (cols.length !== EXPECTED_HEADER.length) {
      throw new Error(`Dòng ${idx + 1} của scenes_seed.csv có ${cols.length} cột (cần ${EXPECTED_HEADER.length}).`);
    }
    const [scene_id, description_vi, description_en, rawCategories, rawActive] = cols.map((c) => c.trim());
    if (!scene_id || seen.has(scene_id)) {
      throw new Error(`scene_id trống hoặc trùng ở dòng ${idx + 1}: "${scene_id}".`);
    }
    seen.add(scene_id);
    const categories = rawCategories
      .split(";")
      .map((c) => c.trim())
      .filter(Boolean);
    if (categories.length === 0) {
      throw new Error(`Dòng ${idx + 1} (${scene_id}) thiếu categories.`);
    }
    rows.push({
      scene_id,
      description_vi,
      description_en,
      categories: JSON.stringify(categories),
      uses: 0,
      wins: 0,
      active: rawActive.toLowerCase() !== "false",
    });
  }
  return rows;
}
