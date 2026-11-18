// Validates every workflow file in n8n/workflows/. Exit 1 if any problem. Used by the kit full check.
// Usage: node n8n/scripts/validate-workflows.mjs [file.json ...]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { WORKFLOWS_DIR } from "./lib/api.mjs";
import { validateWorkflowText } from "./lib/workflows.mjs";

const JSON_EXT = ".json";

function listFiles(args) {
  if (args.length > 0) return args;
  if (!existsSync(WORKFLOWS_DIR)) return [];
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith(JSON_EXT))
    .sort()
    .map((name) => join(WORKFLOWS_DIR, name));
}

const files = listFiles(process.argv.slice(2));
let problems = 0;
for (const file of files) {
  const errors = validateWorkflowText(readFileSync(file, "utf8"), basename(file));
  for (const error of errors) {
    console.error(`[${error.code}] ${error.message_vi}\n  → ${error.action_vi}`);
  }
  problems += errors.length;
}

if (problems > 0) {
  console.error(`KHÔNG ĐẠT: ${problems} lỗi trong ${files.length} workflow.`);
  process.exitCode = 1;
} else {
  console.log(`ĐẠT: ${files.length} workflow hợp lệ.`);
}
