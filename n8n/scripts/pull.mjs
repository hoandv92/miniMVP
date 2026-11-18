// Pulls every non-archived workflow from n8n into n8n/workflows/<name>.json (one file each, stable fields only).
// Usage: node n8n/scripts/pull.mjs
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createClient, fail, loadApiConfig, WORKFLOWS_DIR } from "./lib/api.mjs";
import { normalizeWorkflow, validateWorkflowText, WORKFLOW_NAME_PATTERN, workflowFileName } from "./lib/workflows.mjs";

async function main() {
  const client = createClient(loadApiConfig());
  mkdirSync(WORKFLOWS_DIR, { recursive: true });
  const written = new Set();
  let warnings = 0;

  for await (const raw of client.list("/workflows", { excludePinnedData: "true" })) {
    if (raw.isArchived) continue;
    if (!WORKFLOW_NAME_PATTERN.test(raw.name ?? "")) {
      console.warn(`BỎ QUA: workflow ${JSON.stringify(raw.name)} (id ${raw.id}) không phải snake_case. Đổi tên trong n8n rồi pull lại.`);
      warnings += 1;
      continue;
    }
    const workflow = normalizeWorkflow(raw);
    const fileName = workflowFileName(workflow);
    if (written.has(fileName)) {
      console.warn(`BỎ QUA: có hai workflow cùng tên ${workflow.name}. Đổi tên một cái trong n8n.`);
      warnings += 1;
      continue;
    }
    const text = `${JSON.stringify(workflow, null, 2)}\n`;
    writeFileSync(join(WORKFLOWS_DIR, fileName), text, "utf8");
    written.add(fileName);
    const problems = validateWorkflowText(text, fileName);
    const status = problems.length ? `có ${problems.length} lỗi, chạy validate-workflows để xem` : "ok";
    console.log(`đã ghi n8n/workflows/${fileName} (${status})`);
  }

  if (existsSync(WORKFLOWS_DIR)) {
    for (const name of readdirSync(WORKFLOWS_DIR)) {
      if (name.endsWith(".json") && !written.has(name)) {
        console.warn(`CHÚ Ý: n8n/workflows/${name} không còn trong n8n (không tự xóa; kiểm rồi xóa tay nếu đúng).`);
        warnings += 1;
      }
    }
  }
  console.log(`Xong: ${written.size} workflow, ${warnings} cảnh báo.`);
}

main().catch(fail);
