// Pure helpers for n8n workflow files: validation, normalization for diff-friendly storage, push bodies.
// No I/O here, so everything is unit tested (n8n/scripts/test/workflows.test.mjs).

export const WORKFLOW_NAME_PATTERN = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
export const FORBIDDEN_NODE_TYPES = new Set(["n8n-nodes-base.executeCommand"]);

/** Fields stored in the repo, in this order. Everything else is volatile or runtime state. */
const STORED_FIELDS = ["id", "name", "nodes", "connections", "settings"];
/** Fields the n8n public API accepts on create/update that we manage from the repo. */
const PUSH_FIELDS = ["name", "nodes", "connections", "settings"];
const VOLATILE_NODE_FIELDS = new Set(["createdAt", "updatedAt"]);

export const ErrorCode = Object.freeze({
  JsonInvalid: "JSON_INVALID",
  StructureInvalid: "STRUCTURE_INVALID",
  NameNotSnakeCase: "NAME_NOT_SNAKE_CASE",
  FileNameMismatch: "FILE_NAME_MISMATCH",
  ForbiddenNode: "FORBIDDEN_NODE",
  CodeInvalid: "CODE_SYNTAX_INVALID",
  SecretLikeString: "SECRET_LIKE_STRING",
  EmbeddedCredential: "EMBEDDED_CREDENTIAL",
  RetryMissing: "RETRY_MISSING",
  RetryUnsafe: "RETRY_UNSAFE",
  WebhookAuthMissing: "WEBHOOK_AUTH_MISSING",
  TelegramPollSchedule: "TELEGRAM_POLL_SCHEDULE",
  CredentialAmbiguous: "CREDENTIAL_AMBIGUOUS",
});

const HTTP_REQUEST_NODE = "n8n-nodes-base.httpRequest";
const WEBHOOK_NODE = "n8n-nodes-base.webhook";
const SCHEDULE_TRIGGER_NODE = "n8n-nodes-base.scheduleTrigger";
/** Header Auth credential every webhook must use: the same `X-Bridge-Secret` host_bridge sends (TGL-9, ADR 0014). */
export const WEBHOOK_AUTH_CREDENTIAL_NAME = "host_bridge_secret";
/** telegram_poller is fed by host_bridge through the inbox webhook; it never polls on a timer again (TGL-3). */
const TELEGRAM_POLLER_NAME = "telegram_poller";
/** Retry flags of a host_bridge call that is safe to repeat (Task 12: a dropped Docker connection must not block a task). */
export const HOST_BRIDGE_RETRY = Object.freeze({ retryOnFail: true, maxTries: 3, waitBetweenTries: 1500 });
const HOST_BRIDGE_ROUTE = /:8790(\/[A-Za-z0-9/_-]*)/;
/**
 * Routes safe to call twice: pure logic, file reads, and the watermark clean (a second run finds the cleaned image `clean` and never
 * overwrites the kept original, WMK-9). Flow, Telegram, Gemini, other file writes and Meta are never retried here.
 */
const RETRY_SAFE_ROUTE = /^\/(logic\/[a-z0-9-]+|files\/(read-[a-z0-9-]+|list-[a-z0-9-]+|image-prompts|image-sizes|check-approved|check-video|clean-watermarks))$/;

/** The host_bridge route of an HTTP Request URL ("/logic/validate-ai"), or null when the URL is not host_bridge. */
export function hostBridgeRoute(url) {
  const match = HOST_BRIDGE_ROUTE.exec(String(url ?? ""));
  return match ? match[1] : null;
}

/** True when an HTTP Request to `url` may be sent again after a dropped connection. */
export function isRetrySafeUrl(url) {
  const route = hostBridgeRoute(url);
  return route !== null && RETRY_SAFE_ROUTE.test(route);
}

/** Token shapes that must never be stored in a workflow file. */
const SECRET_PATTERNS = [
  { kind: "Meta access token", pattern: /\bEAA[A-Za-z0-9]{20,}/ },
  { kind: "Bearer token", pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/ },
  { kind: "Telegram bot token", pattern: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/ },
  { kind: "Google API key", pattern: /\b(?:AIza[0-9A-Za-z_-]{30,60}|AQ\.[0-9A-Za-z._-]{30,120})\b/ },
  { kind: "API key sk-…", pattern: /\bsk-[A-Za-z0-9_-]{20,}/ },
  { kind: "JWT", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
];

/** Parameter names whose literal value would be a credential typed straight into a node. */
const SENSITIVE_PARAMETER_NAME = /^(authorization|x-bridge-secret|x-api-key|x-n8n-api-key|api[_-]?key|access[_-]?token|token|secret|password)$/i;
const EXPRESSION_PREFIX = "=";

const ACTION_SECRET_VI = "Xóa giá trị khỏi workflow, tạo credential trong n8n rồi chọn credential đó trong node.";

function issue(code, message_vi, action_vi) {
  return { code, message_vi, action_vi };
}

/** Walks every string in a JSON value, reporting its JSON path. */
function* walkStrings(value, path = "$") {
  if (typeof value === "string") {
    yield [path, value];
  } else if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) yield* walkStrings(item, `${path}[${index}]`);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) yield* walkStrings(item, `${path}.${key}`);
  }
}

/** Finds `{name, value}` pairs (n8n's header/query/body parameter shape) with a sensitive name and a literal value. */
function* walkNameValuePairs(value, path = "$") {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) yield* walkNameValuePairs(item, `${path}[${index}]`);
  } else if (value && typeof value === "object") {
    if (typeof value.name === "string" && typeof value.value === "string") yield [path, value.name, value.value];
    for (const [key, item] of Object.entries(value)) yield* walkNameValuePairs(item, `${path}.${key}`);
  }
}

/**
 * Validates one workflow file. Returns a list of `{code, message_vi, action_vi}`; empty means valid.
 * Messages never echo a matched secret.
 */
export function validateWorkflowText(text, fileName) {
  let workflow;
  try {
    workflow = JSON.parse(text);
  } catch (error) {
    return [issue(ErrorCode.JsonInvalid, `${fileName}: JSON hỏng (${error.message}).`, "Kéo lại workflow bằng pull hoặc sửa lỗi cú pháp.")];
  }

  const errors = [];
  if (!workflow || typeof workflow !== "object" || !Array.isArray(workflow.nodes) || typeof workflow.connections !== "object") {
    errors.push(issue(ErrorCode.StructureInvalid, `${fileName}: thiếu "nodes" hoặc "connections".`, "File phải là workflow xuất từ n8n (dùng pull)."));
    return errors;
  }

  const name = typeof workflow.name === "string" ? workflow.name : "";
  if (!WORKFLOW_NAME_PATTERN.test(name)) {
    errors.push(
      issue(ErrorCode.NameNotSnakeCase, `${fileName}: tên workflow ${JSON.stringify(name)} không phải snake_case tiếng Anh.`, "Đổi tên trong n8n, ví dụ sku_intake, rồi pull lại."),
    );
  } else if (fileName !== workflowFileName(workflow)) {
    errors.push(issue(ErrorCode.FileNameMismatch, `${fileName}: tên file phải là ${name}.json.`, "Đổi tên file cho khớp tên workflow, hoặc pull lại."));
  }

  for (const node of workflow.nodes) {
    if (FORBIDDEN_NODE_TYPES.has(node?.type)) {
      errors.push(
        issue(ErrorCode.ForbiddenNode, `${fileName}: node "${node.name}" là Execute Command, bị cấm trong dự án.`, "Chuyển việc đó sang host_bridge (logic/* hoặc files/*) rồi xóa node."),
      );
    }
    if (node?.type === WEBHOOK_NODE) {
      const credential = node.credentials?.httpHeaderAuth;
      if (node.parameters?.authentication !== "headerAuth" || credential?.name !== WEBHOOK_AUTH_CREDENTIAL_NAME) {
        errors.push(
          issue(
            ErrorCode.WebhookAuthMissing,
            `${fileName}: node "${node.name}" là Webhook nhưng không đòi Header Auth với credential ${WEBHOOK_AUTH_CREDENTIAL_NAME}.`,
            `Đặt Authentication = Header Auth và chọn credential ${WEBHOOK_AUTH_CREDENTIAL_NAME} cho node.`,
          ),
        );
      }
    }
    if (node?.type === SCHEDULE_TRIGGER_NODE && name === TELEGRAM_POLLER_NAME) {
      errors.push(
        issue(
          ErrorCode.TelegramPollSchedule,
          `${fileName}: node "${node.name}" chạy telegram_poller theo lịch, nhưng update đến từ host_bridge qua Webhook telegram_inbox.`,
          "Xóa node lịch; để Webhook là trigger duy nhất (xem docs/decisions/0014-telegram-long-poll-internal-webhook.md).",
        ),
      );
    }
    if (node?.type === HTTP_REQUEST_NODE) {
      const url = node.parameters?.url;
      const retried = node.retryOnFail === true;
      if (isRetrySafeUrl(url)) {
        if (!retried || node.maxTries !== HOST_BRIDGE_RETRY.maxTries || node.waitBetweenTries !== HOST_BRIDGE_RETRY.waitBetweenTries) {
          errors.push(
            issue(
              ErrorCode.RetryMissing,
              `${fileName}: node "${node.name}" gọi ${hostBridgeRoute(url)} (an toàn khi gọi lại) nhưng chưa bật thử lại ${HOST_BRIDGE_RETRY.maxTries} lần, cách ${HOST_BRIDGE_RETRY.waitBetweenTries} ms.`,
              "Đặt retryOnFail = true, maxTries = 3, waitBetweenTries = 1500 cho node.",
            ),
          );
        }
      } else if (retried) {
        errors.push(
          issue(
            ErrorCode.RetryUnsafe,
            `${fileName}: node "${node.name}" bật thử lại cho một lệnh có tác động (Flow, Telegram, Gemini, ghi file hoặc Meta).`,
            "Tắt retryOnFail của node: gọi lại có thể làm việc đó hai lần.",
          ),
        );
      }
    }
    if (node?.type === "n8n-nodes-base.code" && typeof node?.parameters?.jsCode === "string") {
      try {
        new Function(node.parameters.jsCode);
      } catch (error) {
        errors.push(
          issue(
            ErrorCode.CodeInvalid,
            `${fileName}: node "${node.name}" có lỗi cú pháp JavaScript (${error.message}).`,
            "Sửa lại jsCode trong node Code rồi kiểm tra lại.",
          ),
        );
      }
    }
  }

  for (const [path, value] of walkStrings(workflow)) {
    for (const { kind, pattern } of SECRET_PATTERNS) {
      if (pattern.test(value)) {
        errors.push(issue(ErrorCode.SecretLikeString, `${fileName}: có chuỗi giống ${kind} tại ${path}.`, ACTION_SECRET_VI));
      }
    }
  }

  for (const [path, paramName, paramValue] of walkNameValuePairs(workflow.nodes)) {
    if (SENSITIVE_PARAMETER_NAME.test(paramName) && paramValue !== "" && !paramValue.startsWith(EXPRESSION_PREFIX)) {
      errors.push(issue(ErrorCode.EmbeddedCredential, `${fileName}: "${paramName}" được gõ thẳng giá trị tại $.nodes${path.slice(1)}.`, ACTION_SECRET_VI));
    }
  }

  return errors;
}

function pick(source, fields) {
  const result = {};
  for (const field of fields) {
    if (source[field] !== undefined) result[field] = source[field];
  }
  return result;
}

/** Keeps only stable fields so that pull produces small, meaningful diffs. Drops pinData (may hold real customer data). */
export function normalizeWorkflow(raw) {
  const stored = pick(raw, STORED_FIELDS);
  stored.nodes = (stored.nodes ?? []).map((node) =>
    Object.fromEntries(Object.entries(node).filter(([key]) => !VOLATILE_NODE_FIELDS.has(key))),
  );
  return stored;
}

/** Body for POST/PUT /api/v1/workflows. */
export function toPushBody(workflow) {
  return pick(workflow, PUSH_FIELDS);
}

/**
 * A credential written by name only (telegram_bot: the API cannot list credentials) takes the id of a credential the live
 * workflows already use: the one with the same name, else the only one of its type. Several and none with the name → a
 * problem, never a guess. No live workflow uses the type (new install) → left as written.
 */
export function resolveCredentialIds(workflow, liveWorkflows) {
  const known = new Map();
  for (const node of liveWorkflows.flatMap((live) => live.nodes ?? [])) {
    for (const [type, credential] of Object.entries(node.credentials ?? {})) {
      if (!credential?.id) continue;
      if (!known.has(type)) known.set(type, new Map());
      known.get(type).set(credential.id, credential.name);
    }
  }
  const mapped = new Map();
  const problems = new Map();
  const copy = structuredClone(workflow);
  for (const node of copy.nodes ?? []) {
    for (const [type, credential] of Object.entries(node.credentials ?? {})) {
      const candidates = [...(known.get(type) ?? [])];
      if (credential.id || candidates.length === 0) continue;
      const sameName = candidates.filter(([, name]) => name === credential.name);
      const matches = sameName.length > 0 ? sameName : candidates;
      const key = `${type}:${credential.name}`;
      if (matches.length > 1) {
        problems.set(key, issue(
          ErrorCode.CredentialAmbiguous,
          `${workflow.name}: n8n có ${matches.length} credential loại ${type}, không biết "${credential.name}" là cái nào.`,
          `Đổi tên đúng một credential trong n8n thành "${credential.name}" rồi đẩy lại.`,
        ));
        continue;
      }
      const [id, liveName] = matches[0];
      node.credentials[type] = { id, name: liveName };
      const entry = mapped.get(key) ?? { type, name: credential.name, id, live_name: liveName, nodes: 0 };
      entry.nodes += 1;
      mapped.set(key, entry);
    }
  }
  return { workflow: copy, mapped: [...mapped.values()], problems: [...problems.values()] };
}

/** File name for a workflow; refuses anything that is not a plain snake_case name. */
export function workflowFileName(workflow) {
  if (!WORKFLOW_NAME_PATTERN.test(workflow?.name ?? "")) {
    throw new Error(`Workflow name is not snake_case: ${JSON.stringify(workflow?.name)}`);
  }
  return `${workflow.name}.json`;
}
