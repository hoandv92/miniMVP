// Pushes workflow files from n8n/workflows/ to n8n. Validates everything first and pushes nothing if any file fails.
// Existing id on the server → update (PUT); otherwise create (POST) and write the new id back into the file.
// Does not activate or publish workflows.
// Usage: node n8n/scripts/push.mjs [name.json ...]
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ApiError, createClient, fail, loadApiConfig, WORKFLOWS_DIR } from "./lib/api.mjs";
import { normalizeWorkflow, resolveCredentialIds, toPushBody, validateWorkflowText } from "./lib/workflows.mjs";

const HTTP_NOT_FOUND = 404;

function selectFiles(args) {
  if (args.length > 0) return args.map((arg) => join(WORKFLOWS_DIR, basename(arg)));
  if (!existsSync(WORKFLOWS_DIR)) return [];
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => join(WORKFLOWS_DIR, name));
}

async function existsOnServer(client, id) {
  if (!id) return false;
  try {
    await client.request("GET", `/workflows/${encodeURIComponent(id)}?excludePinnedData=true`);
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.status === HTTP_NOT_FOUND) return false;
    throw error;
  }
}

async function main() {
  const files = selectFiles(process.argv.slice(2));
  const loaded = files.map((file) => ({ file, text: readFileSync(file, "utf8") }));

  const problems = loaded.flatMap(({ file, text }) => validateWorkflowText(text, basename(file)));
  if (problems.length > 0) {
    for (const problem of problems) console.error(`[${problem.code}] ${problem.message_vi}\n  → ${problem.action_vi}`);
    throw new Error(`${problems.length} lỗi kiểm tra, không đẩy workflow nào.`);
  }

  const client = createClient(loadApiConfig());
  const live = [];
  for await (const workflow of client.list("/workflows")) live.push(workflow);
  const resolved = loaded.map(({ file, text }) => {
    const source = JSON.parse(text);
    return { file, source, ...resolveCredentialIds(source, live) };
  });
  const unresolved = resolved.flatMap((entry) => entry.problems);
  if (unresolved.length > 0) {
    for (const problem of unresolved) console.error(`[${problem.code}] ${problem.message_vi}\n  → ${problem.action_vi}`);
    throw new Error(`${unresolved.length} lỗi credential, không đẩy workflow nào.`);
  }

  for (const { file, source, workflow, mapped } of resolved) {
    for (const item of mapped) console.log(`${workflow.name}: ${item.name} → credential "${item.live_name}" (${item.nodes} node)`);
    const body = toPushBody(workflow);
    if (await existsOnServer(client, workflow.id)) {
      await client.request("PUT", `/workflows/${encodeURIComponent(workflow.id)}`, body);
      console.log(`đã cập nhật ${workflow.name} (id ${workflow.id})`);
    } else {
      const created = await client.request("POST", "/workflows", body);
      writeFileSync(file, `${JSON.stringify(normalizeWorkflow({ ...source, id: created.id }), null, 2)}\n`, "utf8");
      console.log(`đã tạo ${workflow.name} (id mới ${created.id}, đã ghi vào file)`);
    }
  }
  console.log(`Xong: ${loaded.length} workflow.`);
}

main().catch(fail);
