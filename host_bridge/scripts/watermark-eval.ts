/**
 * WMK-8: measures the watermark detector on images a person labelled by eye.
 *
 *   npx tsx scripts/watermark-eval.ts <labels.csv>
 *
 * `labels.csv` (outside the repo, e.g. D:\camflow\flow\watermark_labels.csv): header `path,label`, with `label` one of
 * `sparkle`, `ai_pill`, `clean`. Paths are absolute. Images are only read. Prints, per label, how many images ended in each
 * outcome, the images the detector got wrong, and the confidence of every `uncertain` one so the threshold can be judged.
 */
import { readFileSync } from "node:fs";
import { decodePng } from "../src/files/png.js";
import { analyseWatermark, SPARKLE_CONFIDENCE_MIN, WatermarkOutcome } from "../src/logic/watermark-detect.js";

const LabelValue = { Sparkle: "sparkle", AiPill: "ai_pill", Clean: "clean" } as const;
const KNOWN_LABELS: readonly string[] = Object.values(LabelValue);
const HEADER_LINES = 1;

interface Row {
  path: string;
  label: string;
}

function readLabels(file: string): Row[] {
  return readFileSync(file, "utf8")
    .split(/\r?\n/)
    .slice(HEADER_LINES)
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const cut = line.lastIndexOf(",");
      return { path: line.slice(0, cut), label: line.slice(cut + 1).trim() };
    });
}

function main(): void {
  const file = process.argv[2];
  if (!file) {
    console.error("usage: watermark-eval.ts <labels.csv>");
    process.exitCode = 1;
    return;
  }
  const rows = readLabels(file);
  const table = new Map<string, Map<string, number>>();
  const wrong: string[] = [];
  const unsure: string[] = [];
  let falseRemovals = 0;
  const started = performance.now();
  for (const row of rows) {
    if (!KNOWN_LABELS.includes(row.label)) throw new Error(`unknown label "${row.label}" for ${row.path}`);
    const image = decodePng(readFileSync(row.path));
    const result = analyseWatermark(image);
    const key = `${row.label} ${image.width}`;
    const counts = table.get(key) ?? new Map<string, number>();
    counts.set(result.outcome, (counts.get(result.outcome) ?? 0) + 1);
    table.set(key, counts);
    const removedWrongly = result.outcome === WatermarkOutcome.Removed && row.label !== LabelValue.Sparkle;
    if (removedWrongly) falseRemovals++;
    const rightAnswer =
      (row.label === LabelValue.Sparkle && result.outcome === WatermarkOutcome.Removed) ||
      (row.label === LabelValue.AiPill && result.outcome === WatermarkOutcome.AiPillDetected) ||
      (row.label === LabelValue.Clean && result.outcome === WatermarkOutcome.Clean);
    if (result.outcome === WatermarkOutcome.Uncertain) unsure.push(`${row.label} ${image.width} confidence ${result.confidence.toFixed(2)}  ${row.path}`);
    else if (!rightAnswer) wrong.push(`${row.label} ${image.width} -> ${result.outcome}  ${row.path}`);
  }
  const elapsed = performance.now() - started;
  console.log(`threshold SPARKLE_CONFIDENCE_MIN = ${SPARKLE_CONFIDENCE_MIN}; ${rows.length} images, ${(elapsed / rows.length).toFixed(0)} ms each (read + analyse)`);
  for (const [key, counts] of [...table.entries()].sort()) {
    console.log(`${key.padEnd(16)} ${[...counts.entries()].map(([outcome, count]) => `${outcome}=${count}`).join("  ")}`);
  }
  console.log(`false removals (clean or pill image removed): ${falseRemovals}`);
  console.log(`wrong, not flagged (${wrong.length}):`);
  for (const line of wrong) console.log(`  ${line}`);
  console.log(`uncertain, kept and flagged (${unsure.length}):`);
  for (const line of unsure) console.log(`  ${line}`);
}

main();
