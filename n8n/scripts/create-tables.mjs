// Creates the n8n Data Tables defined in n8n/data_tables/*.json and seeds the settings rows.
// Idempotent: never deletes or retypes columns or tables; never overwrites existing settings values.
// Usage: node n8n/scripts/create-tables.mjs
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createClient, fail, loadApiConfig } from "./lib/api.mjs";

const DATA_TABLES_DIR = fileURLToPath(new URL("../data_tables/", import.meta.url));
const TABLE_FILE_SUFFIX = ".json";
const SETTINGS_ROWS_SUFFIX = ".rows.json";
const SETTINGS_TABLE = "settings";
const SETTINGS_KEY_COLUMN = "key";
const DATA_TABLES_PATH = "/data-tables";
const CHANGE_LOG_PREFIX = "  ";

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function loadTableDefinitions() {
  return readdirSync(DATA_TABLES_DIR)
    .filter((name) => name.endsWith(TABLE_FILE_SUFFIX) && !name.endsWith(SETTINGS_ROWS_SUFFIX))
    .sort()
    .map((name) => readJson(join(DATA_TABLES_DIR, name)));
}

async function findExistingTables(client) {
  const byName = new Map();
  for await (const table of client.list(DATA_TABLES_PATH)) {
    if (byName.has(table.name)) {
      console.warn(`CẢNH BÁO: có hai bảng cùng tên ${table.name} trong n8n. Dùng bảng đầu tiên, kiểm tay.`);
      continue;
    }
    byName.set(table.name, table);
  }
  return byName;
}

async function syncColumns(client, table, definition) {
  const existing = await client.request("GET", `${DATA_TABLES_PATH}/${table.id}/columns`);
  const byName = new Map(existing.map((column) => [column.name, column]));
  let added = 0;
  for (const wanted of definition.columns) {
    const current = byName.get(wanted.name);
    if (!current) {
      await client.request("POST", `${DATA_TABLES_PATH}/${table.id}/columns`, { name: wanted.name, type: wanted.type });
      console.log(`${CHANGE_LOG_PREFIX}đã thêm cột ${definition.name}.${wanted.name} (${wanted.type})`);
      added += 1;
    } else if (current.type !== wanted.type) {
      console.warn(
        `${CHANGE_LOG_PREFIX}CẢNH BÁO: cột ${definition.name}.${wanted.name} đang là ${current.type}, hợp đồng yêu cầu ${wanted.type}. Không tự đổi; sửa tay nếu cần.`,
      );
    }
  }
  return added;
}

async function ensureTables(client, definitions) {
  const existing = await findExistingTables(client);
  const ids = new Map();
  let created = 0;
  let addedColumns = 0;

  for (const definition of definitions) {
    const table = existing.get(definition.name);
    if (table) {
      ids.set(definition.name, table.id);
      addedColumns += await syncColumns(client, table, definition);
      continue;
    }
    const response = await client.request("POST", DATA_TABLES_PATH, {
      name: definition.name,
      columns: definition.columns,
    });
    ids.set(definition.name, response.id);
    console.log(`đã tạo bảng ${definition.name} (${definition.columns.length} cột)`);
    created += 1;
  }
  return { ids, created, addedColumns };
}

async function seedSettings(client, tableId, rows) {
  const existingKeys = new Set();
  for await (const row of client.list(`${DATA_TABLES_PATH}/${tableId}/rows`)) {
    existingKeys.add(row[SETTINGS_KEY_COLUMN]);
  }
  const missing = rows.filter((row) => !existingKeys.has(row[SETTINGS_KEY_COLUMN]));
  if (missing.length === 0) return 0;
  await client.request("POST", `${DATA_TABLES_PATH}/${tableId}/rows`, { data: missing, returnType: "count" });
  console.log(`đã thêm ${missing.length} dòng settings còn thiếu (giá trị đã có không bị ghi đè)`);
  return missing.length;
}

async function main() {
  const client = createClient(loadApiConfig());
  const definitions = loadTableDefinitions();
  const settingsRows = readJson(join(DATA_TABLES_DIR, `${SETTINGS_TABLE}${SETTINGS_ROWS_SUFFIX}`));

  const { ids, created, addedColumns } = await ensureTables(client, definitions);
  const seededRows = await seedSettings(client, ids.get(SETTINGS_TABLE), settingsRows);

  const changed = created + addedColumns + seededRows;
  console.log(
    changed === 0
      ? "Xong: không có thay đổi (bảng và settings đã đủ)."
      : `Xong: tạo ${created} bảng, thêm ${addedColumns} cột, thêm ${seededRows} dòng settings.`,
  );
}

main().catch(fail);
