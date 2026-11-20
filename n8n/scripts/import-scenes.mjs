// Imports sop/scenes_seed.csv into the n8n `scenes` Data Table.
// Idempotent: inserts only scene_ids that do not already exist; never overwrites uses/wins/active.
// Usage: node n8n/scripts/import-scenes.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createClient, fail, loadApiConfig } from "./lib/api.mjs";
import { parseScenesCsv } from "./lib/scenes-csv.mjs";

const SCENES_CSV_PATH = fileURLToPath(new URL("../../sop/scenes_seed.csv", import.meta.url));
const SCENES_TABLE_NAME = "scenes";

async function main() {
  const seedRows = parseScenesCsv(readFileSync(SCENES_CSV_PATH, "utf8"));
  const client = createClient(loadApiConfig());

  let scenesTable = null;
  for await (const table of client.list("/data-tables")) {
    if (table.name === SCENES_TABLE_NAME) {
      scenesTable = table;
      break;
    }
  }
  if (!scenesTable) {
    throw new Error("Chưa thấy bảng Data Table 'scenes' trong n8n. Chạy node n8n/scripts/create-tables.mjs trước.");
  }

  const existingIds = new Set();
  for await (const row of client.list(`/data-tables/${scenesTable.id}/rows`)) {
    if (row.scene_id) existingIds.add(row.scene_id);
  }

  const missing = seedRows.filter((row) => !existingIds.has(row.scene_id));
  if (missing.length === 0) {
    console.log(`Xong: bảng scenes đã có đủ ${existingIds.size} bối cảnh, không thêm mới.`);
    return;
  }

  await client.request("POST", `/data-tables/${scenesTable.id}/rows`, {
    data: missing,
    returnType: "count",
  });
  console.log(`Đã nhập ${missing.length} bối cảnh mới vào bảng scenes (tổng cộng ${existingIds.size + missing.length}).`);
}

main().catch(fail);
