import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseScenesCsv } from "../lib/scenes-csv.mjs";

const CSV_PATH = fileURLToPath(new URL("../../../sop/scenes_seed.csv", import.meta.url));

test("parseScenesCsv parses sop/scenes_seed.csv with quoted commas and JSON categories", () => {
  const rows = parseScenesCsv(readFileSync(CSV_PATH, "utf8"));
  assert.equal(rows.length, 232); // 30 seeds + travel_spot, home_entry (2026-12-03) + 200 modern city, suburb and resort scenes (2026-12-18)
  const first = rows[0];
  assert.equal(first.scene_id, "kitchen_morning");
  assert.equal(first.description_vi, "Bếp gia đình buổi sáng, nắng qua cửa sổ");
  assert.equal(first.categories, '["kitchen","home_living"]');
  assert.equal(first.uses, 0);
  assert.equal(first.wins, 0);
  assert.equal(first.active, true);
});

test("parseScenesCsv rejects duplicate scene_id or malformed header", () => {
  assert.throws(() => parseScenesCsv("a,b\n1,2"), /Tiêu đề/);
  assert.throws(
    () =>
      parseScenesCsv(
        "scene_id,description_vi,description_en,categories,active\ns1,vi,en,all,true\ns1,vi2,en2,all,true",
      ),
    /trùng/,
  );
});
