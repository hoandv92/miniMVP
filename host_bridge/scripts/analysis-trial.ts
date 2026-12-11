/**
 * One-off measurement (plan 2026-12-11 Task 1, INT-2): one Gemini analysis call carrying up to ten source photos of a SKU,
 * built like the analyze_product step of sku_intake, plus an `image_facts` list to judge how well text on the photos is read.
 *
 * Run from host_bridge:  npx tsx scripts/analysis-trial.ts <SKU> [--model=<name>]
 *
 * Keys come from the repo `.env` through loadConfig and are never printed. Only reads the SKU folder; writes nothing.
 */
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError, loadConfig } from "../src/config.js";
import { GEMINI_IMAGE_MIME } from "../src/files/analysis.js";
import { listFiles, PRODUCT_INFO_FILE, SOURCE_FOLDER } from "../src/files/intake.js";
import { PathGuardError, resolveSkuPath } from "../src/files/paths.js";
import { createGeminiKeyPool, GeminiError, summariseAttempts } from "../src/gemini/client.js";
import { createGeminiSettingsSource } from "../src/gemini/settings.js";
import { sceneCategories } from "../src/logic/inputs.js";

const ENV_FILE = fileURLToPath(new URL("../../.env", import.meta.url));
const SOP_DIR = fileURLToPath(new URL("../../sop/", import.meta.url));
const TRIAL_EXTENSIONS: readonly string[] = [".jpg", ".jpeg", ".webp"];
const MAX_IMAGES = 10;
const MAX_TOTAL_BYTES = 14_000_000;
/** Same as `settings.gemini_model_vision` (docs/contracts/ai_calls.md). */
const DEFAULT_MODEL = "gemini-3.8-flash";
/** Wait long enough to see the real duration of one call instead of the relay's 75 s image timeout. */
const TRIAL_CALL_TIMEOUT_MS = 180_000;
/** Plan stop threshold: one analysis call above this stops the remaining tasks. */
const STOP_THRESHOLD_MS = 100_000;
const MS_PER_SECOND = 1000;

const IMAGE_FACTS_RULES = `
Extra output for this trial:
- "image_facts": short Vietnamese sentences, one technical specification each, read from text printed on the photos (size, weight, battery, connectivity version, frequency bands, power, capacity, material, items in the box, detachable parts...). Copy numbers and units exactly as printed: no conversion, no rounding, never add "khoảng" or "tương đương". Translate Chinese text into Vietnamese. Never include prices, money, promotions, percentages, warranty, returns, delivery times, shop names, brands, model numbers, phone numbers or links. Only facts you can actually read on a photo.
- "image_fact_sources": same length and order as image_facts; each item is the exact file name (from Source file names) of the photo the fact was read from.`;

interface TrialImage {
  path: string;
  bytes: number;
}

function pickImages(files: readonly { path: string; bytes: number }[]): TrialImage[] {
  const picked: TrialImage[] = [];
  let total = 0;
  const candidates = files
    .filter((file) => TRIAL_EXTENSIONS.includes(extname(file.path).toLowerCase()))
    .sort((a, b) => b.bytes - a.bytes);
  for (const file of candidates) {
    if (picked.length >= MAX_IMAGES) break;
    if (total + file.bytes > MAX_TOTAL_BYTES) continue;
    picked.push(file);
    total += file.bytes;
  }
  return picked;
}

function responseSchema(categories: readonly string[], names: readonly string[]): Record<string, unknown> {
  const strings = { type: "ARRAY", items: { type: "STRING" } };
  return {
    type: "OBJECT",
    required: [
      "name",
      "category",
      "colors",
      "sizes",
      "gender",
      "age_min",
      "age_max",
      "selling_points",
      "material",
      "shape",
      "fragile_details",
      "reference_images",
      "image_facts",
      "image_fact_sources",
    ],
    properties: {
      name: { type: "STRING" },
      category: { type: "STRING", enum: categories },
      colors: strings,
      sizes: strings,
      gender: { type: "STRING", enum: ["all", "male", "female"] },
      age_min: { type: "INTEGER" },
      age_max: { type: "INTEGER" },
      selling_points: strings,
      material: { type: "STRING" },
      shape: { type: "STRING" },
      fragile_details: strings,
      reference_images: { type: "ARRAY", items: { type: "STRING", enum: names } },
      image_facts: strings,
      image_fact_sources: { type: "ARRAY", items: { type: "STRING", enum: names } },
    },
  };
}

function fill(template: string, values: Record<string, string>): string {
  return Object.entries(values).reduce((acc, [key, value]) => acc.split(key).join(value), template);
}

async function main(argv: readonly string[]): Promise<number> {
  const sku = (argv.find((arg) => !arg.startsWith("--")) ?? "").toUpperCase();
  const model = argv.find((arg) => arg.startsWith("--model="))?.slice("--model=".length) || DEFAULT_MODEL;
  if (sku === "") {
    console.error("Cách dùng: npx tsx scripts/analysis-trial.ts <SKU> [--model=<tên model>]");
    return 2;
  }
  process.loadEnvFile(ENV_FILE);
  const config = loadConfig();
  if (config.geminiApiKeys.length === 0) {
    console.error("GEMINI_API_KEYS trong .env đang trống; không gọi được Gemini.");
    return 1;
  }

  const sourceDir = resolveSkuPath(config.dataRoot, sku, SOURCE_FOLDER);
  const images = pickImages(await listFiles(sourceDir));
  if (images.length === 0) {
    console.error(`Không có ảnh .jpg/.jpeg/.webp trong ${SOURCE_FOLDER} của ${sku}.`);
    return 1;
  }
  const names = images.map((image) => image.path);
  const totalBytes = images.reduce((sum, image) => sum + image.bytes, 0);
  console.log(`SKU ${sku}, model ${model}: ${images.length} ảnh, ${totalBytes} byte thô`);
  for (const image of images) console.log(`  ${image.path}  ${image.bytes}`);

  const productInfo = await readFile(join(sourceDir, PRODUCT_INFO_FILE), "utf8").catch(() => "");
  const categories = sceneCategories(await readFile(join(SOP_DIR, "scenes_seed.csv"), "utf8"));
  const template = await readFile(join(SOP_DIR, "prompts", "analyze_product.md"), "utf8");
  const prompt =
    fill(template, {
      "{{product_info_text}}": productInfo,
      "{{source_file_names}}": JSON.stringify(names),
      "{{categories}}": categories.join(", "),
    }) + IMAGE_FACTS_RULES;

  const parts: unknown[] = [{ text: prompt }];
  for (const image of images) {
    const data = await readFile(join(sourceDir, image.path));
    parts.push({ text: `Image file: ${image.path}` });
    parts.push({ inline_data: { mime_type: GEMINI_IMAGE_MIME[extname(image.path).toLowerCase()], data: data.toString("base64") } });
  }

  const settings = createGeminiSettingsSource(join(SOP_DIR, "gemini.json"));
  const pool = createGeminiKeyPool({
    keys: config.geminiApiKeys,
    settings: () => ({ ...settings.get(), image_call_timeout_ms: TRIAL_CALL_TIMEOUT_MS }),
  });
  const startedAt = Date.now();
  try {
    const result = await pool.generate({
      model,
      fallbackModels: [],
      contents: [{ role: "user", parts }],
      generationConfig: { responseMimeType: "application/json", responseSchema: responseSchema(categories, names) },
    });
    const elapsedMs = Date.now() - startedAt;
    console.log(`Thời gian: ${(elapsedMs / MS_PER_SECOND).toFixed(1)} s (model trả lời: ${result.model}, khóa số ${result.key_index})`);
    console.log(`Các lần thử: ${summariseAttempts(result.attempts)}`);
    console.log(`usageMetadata: ${JSON.stringify(result.usageMetadata)}`);
    const candidate = result.candidates[0] as { content?: { parts?: { text?: string }[] }; finishReason?: string } | undefined;
    const text = (candidate?.content?.parts ?? []).map((part) => part.text ?? "").join("");
    console.log(`finishReason: ${candidate?.finishReason ?? "(không có)"}`);
    try {
      console.log(JSON.stringify(JSON.parse(text), null, 2));
    } catch {
      console.log(`Phản hồi không phải JSON:\n${text}`);
      if (result.promptFeedback !== undefined) console.log(`promptFeedback: ${JSON.stringify(result.promptFeedback)}`);
      return 1;
    }
    if (elapsedMs > STOP_THRESHOLD_MS) {
      console.error(`Quá ngưỡng dừng ${STOP_THRESHOLD_MS / MS_PER_SECOND} s.`);
      return 1;
    }
    return 0;
  } catch (error) {
    const elapsedMs = Date.now() - startedAt;
    console.error(`Lỗi sau ${(elapsedMs / MS_PER_SECOND).toFixed(1)} s.`);
    if (error instanceof GeminiError) {
      console.error(`${error.code}: ${error.message_vi}`);
      console.error(`Các lần thử: ${summariseAttempts(error.attempts ?? [])}`);
      return 1;
    }
    throw error;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof ConfigError || error instanceof PathGuardError) {
      console.error(error.message_vi);
    } else {
      console.error(`Lỗi không lường trước: ${error instanceof Error ? error.message : String(error)}`);
    }
    process.exitCode = 1;
  },
);
