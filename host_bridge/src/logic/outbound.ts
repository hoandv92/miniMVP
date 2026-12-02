/**
 * Outbound dedupe rules (LCH-1; table `outbound_actions` and "Quy tắc chống trùng" of docs/contracts/data_tables.md).
 * Every action sent to Meta, Pancake or Google Sheets is decided here once per idempotency key. Pure: the workflow reads the
 * rows, calls this, then writes `record` (read before write; launch_runner runs one at a time).
 */
import type { LogicIssue } from "./issue.js";
import { DEFAULT_SKU_PATTERN_SOURCE } from "./inputs.js";

/** Enum `outbound_actions.action`; P5 uses `video_upload` and `post`. */
export const OutboundAction = {
  VideoUpload: "video_upload",
  Post: "post",
  MessageTemplate: "message_template",
  Campaign: "campaign",
  Adset: "adset",
  Ad: "ad",
  PancakePhotos: "pancake_photos",
  PancakeQuickReply: "pancake_quick_reply",
  ReportRow: "report_row",
} as const;
export type OutboundAction = (typeof OutboundAction)[keyof typeof OutboundAction];

export const OutboundState = { Started: "started", Done: "done", Failed: "failed" } as const;
export type OutboundState = (typeof OutboundState)[keyof typeof OutboundState];

export const OutboundDecision = { Create: "create", Skip: "skip", Lookup: "lookup" } as const;
export type OutboundDecision = (typeof OutboundDecision)[keyof typeof OutboundDecision];

/** `external_id` of everything a dry run "creates"; a real run never trusts such a row. */
export const DRY_RUN_EXTERNAL_ID = "DRY_RUN";
/**
 * Actions keyed per post run `NN` (LCH-2, amend 2026-12-02): `SKU:fanpage:video_upload:NN`, `SKU:fanpage:post:NN`. A retry of
 * the same run never creates a second post; a new run on the same fanpage is a new post. P5 rows without `NN` are run 01.
 */
export const PER_RUN_ACTIONS: readonly OutboundAction[] = [OutboundAction.VideoUpload, OutboundAction.Post];
/** The default flow's post run; P5 keys without `NN` belong to it. */
export const FIRST_RUN = 1;
export const KEY_SEPARATOR = ":";
export const SEQ_MIN = 1;
export const SEQ_MAX = 99;
const SEQ_WIDTH = 2;
/** Same rule as the fanpage folders (khmer-flow): lower case, digits, single underscores. */
const FANPAGE_KEY_PATTERN = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
const ACTIONS: readonly string[] = Object.values(OutboundAction);
const STATES: readonly string[] = Object.values(OutboundState);
/** A row without a readable time sorts before every row with one. */
const UNKNOWN_TIME = Number.NEGATIVE_INFINITY;

export interface OutboundKeyInput {
  sku: string;
  fanpage: string;
  action: string;
  seq?: number | null;
  /** Regular expression source of `settings.sku_pattern`; default `^[A-Z][A-Z0-9]{2,15}$`. */
  sku_pattern?: string | null;
}

export interface OutboundKey {
  ok: true;
  key: string;
  sku: string;
  fanpage: string;
  action: OutboundAction;
  seq: number | null;
}

type Failure = { ok: false; error: LogicIssue };
export type OutboundKeyResult = OutboundKey | Failure;

/** A row of `outbound_actions` as n8n returns it (other columns such as `id` pass through). */
export interface OutboundRow {
  idempotency_key?: string | null;
  sku?: string | null;
  fanpage?: string | null;
  action?: string | null;
  state?: string | null;
  external_id?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  [column: string]: unknown;
}

export interface DecideOutboundInput extends OutboundKeyInput {
  rows: readonly OutboundRow[];
  dry_run: boolean;
  /** Post run `NN` of a per-run action (`video_upload`, `post`); default 01 (`seq` is read as the run too). Refused on other actions. */
  run?: number | null;
}

/** The row the caller writes next (insert, or update `row` when it is not null). */
export interface OutboundRecord {
  idempotency_key: string;
  sku: string;
  fanpage: string;
  action: OutboundAction;
  state: OutboundState;
  external_id: string;
}

export interface OutboundDecisionResult {
  ok: true;
  /** The key the run's rows are written under: the deciding row's own key (a P5 row keeps its key without `NN`), else `...:NN`. */
  key: string;
  /** Post run of a per-run action; null for other actions. */
  run: number | null;
  decision: OutboundDecision;
  /** `skip`: the id to use; dry-run `create`: `DRY_RUN`; otherwise null (the id comes from the outside call). */
  external_id: string | null;
  /** The row the decision was taken from, or null when no row counts. */
  row: OutboundRow | null;
  /** What to write next, or null when nothing is written before the next step. */
  record: OutboundRecord | null;
  dry_run: boolean;
  message_vi: string;
}

export type DecideOutboundResult = OutboundDecisionResult | Failure;

const fail = (code: string, message_vi: string, action_vi: string): Failure => ({ ok: false, error: { code, message_vi, action_vi } });

const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value).trim());

export function outboundKey(input: OutboundKeyInput): OutboundKeyResult {
  const patternSource = text(input.sku_pattern) || DEFAULT_SKU_PATTERN_SOURCE;
  let pattern: RegExp;
  try {
    pattern = new RegExp(patternSource);
  } catch {
    return fail("OUTBOUND_SKU_PATTERN_INVALID", `Mẫu SKU "${patternSource}" không phải biểu thức chính quy hợp lệ.`, "Sửa settings.sku_pattern rồi chạy lại.");
  }
  const sku = text(input.sku).toUpperCase();
  if (sku === "" || sku.includes(KEY_SEPARATOR) || !pattern.test(sku)) {
    return fail("OUTBOUND_SKU_INVALID", `SKU "${sku}" không hợp lệ để làm khóa chống trùng.`, `Dùng mã SKU khớp mẫu ${patternSource}, không chứa dấu "${KEY_SEPARATOR}".`);
  }
  const fanpage = text(input.fanpage).toLowerCase();
  if (!FANPAGE_KEY_PATTERN.test(fanpage)) {
    return fail("OUTBOUND_FANPAGE_INVALID", `Mã fanpage "${fanpage}" không hợp lệ.`, "Dùng mã fanpage trong sop/fanpages.json: chữ thường, số, gạch dưới, ví dụ golden_home.");
  }
  const action = text(input.action);
  if (!ACTIONS.includes(action)) {
    return fail("OUTBOUND_ACTION_INVALID", `Hành động "${action}" không có trong danh sách outbound_actions.`, `Dùng một trong: ${ACTIONS.join(", ")}.`);
  }
  const seq = input.seq ?? null;
  if (seq !== null && (!Number.isInteger(seq) || seq < SEQ_MIN || seq > SEQ_MAX)) {
    return fail("OUTBOUND_SEQ_INVALID", `Số thứ tự "${String(seq)}" không hợp lệ.`, `Dùng số nguyên từ ${SEQ_MIN} đến ${SEQ_MAX}.`);
  }
  const parts = [sku, fanpage, action];
  if (seq !== null) {
    parts.push(String(seq).padStart(SEQ_WIDTH, "0"));
  }
  return { ok: true, key: parts.join(KEY_SEPARATOR), sku, fanpage, action: action as OutboundAction, seq };
}

function rowTime(row: OutboundRow): number {
  for (const value of [row.updated_at, row.created_at]) {
    const ms = Date.parse(text(value));
    if (!Number.isNaN(ms)) {
      return ms;
    }
  }
  return UNKNOWN_TIME;
}

/** The latest row by `updated_at`, then `created_at`; on a tie (or no time) the later row of the list. */
function latest(rows: readonly OutboundRow[]): OutboundRow | null {
  let best: OutboundRow | null = null;
  let bestTime = UNKNOWN_TIME;
  for (const row of rows) {
    const time = rowTime(row);
    if (best === null || time >= bestTime) {
      best = row;
      bestTime = time;
    }
  }
  return best;
}

/** `done`, or `started` with an id (the outside call answered but the `done` write was lost): the object exists outside. */
const isFinished = (row: OutboundRow) => row.state === OutboundState.Done || (row.state === OutboundState.Started && text(row.external_id) !== "");

/**
 * Decide one outbound action. Rows of the key are compared by `idempotency_key` (trimmed, exact); for run 01 of a per-run action
 * the P5 key without `NN` counts too. A real run ignores rows whose `external_id` is `DRY_RUN`. Any finished row wins (latest of
 * them); otherwise the latest row decides. What is written next keeps the key of the row the decision came from, so the workflow's
 * updates (filtered on the key) reach that row; with no row it is the run key `...:NN`.
 */
export function decideOutbound(input: DecideOutboundInput): DecideOutboundResult {
  const perRun = PER_RUN_ACTIONS.includes(text(input.action) as OutboundAction);
  const hasRun = input.run !== undefined && input.run !== null;
  if (hasRun && !perRun) {
    return fail("OUTBOUND_RUN_UNSUPPORTED", `Hành động "${text(input.action)}" không chia theo lượt đăng.`, `Chỉ gửi run cho ${PER_RUN_ACTIONS.join(", ")}; hành động khác dùng seq.`);
  }
  const run = perRun ? (input.run ?? input.seq ?? FIRST_RUN) : null;
  const keyed = outboundKey({ ...input, seq: perRun ? run : input.seq });
  if (!keyed.ok) {
    return keyed;
  }
  const { sku, fanpage, action } = keyed;
  const legacy = run === FIRST_RUN ? [sku, fanpage, action].join(KEY_SEPARATOR) : null;
  const keys = legacy ? [keyed.key, legacy] : [keyed.key];
  const rows = input.rows.filter((row) => keys.includes(text(row.idempotency_key)) && (input.dry_run || text(row.external_id) !== DRY_RUN_EXTERNAL_ID));
  const unknown = rows.find((row) => !STATES.includes(text(row.state)));
  if (unknown) {
    return fail(
      "OUTBOUND_STATE_INVALID",
      `Dòng outbound_actions ${text(unknown.idempotency_key)} có trạng thái "${text(unknown.state)}" không rõ; không đoán để tránh tạo trùng.`,
      `Sửa cột state của dòng đó thành ${STATES.join(" | ")} rồi chạy lại.`,
    );
  }
  const finished = latest(rows.filter(isFinished));
  const current = finished ?? latest(rows);
  const key = current ? text(current.idempotency_key) : keyed.key;
  const record = (state: OutboundState, external_id: string): OutboundRecord => ({ idempotency_key: key, sku, fanpage, action, state, external_id });
  const answer = (decision: OutboundDecision, row: OutboundRow | null, external_id: string | null, next: OutboundRecord | null, message_vi: string): OutboundDecisionResult => ({
    ok: true,
    key,
    run,
    decision,
    external_id,
    row,
    record: next,
    dry_run: input.dry_run,
    message_vi,
  });

  if (finished) {
    const id = text(finished.external_id);
    const repair = finished.state === OutboundState.Started ? record(OutboundState.Done, id) : null;
    return answer(OutboundDecision.Skip, finished, id || null, repair, `${key} đã làm xong (mã ${id || "không có"}), bỏ qua.`);
  }
  if (current?.state === OutboundState.Started) {
    return answer(OutboundDecision.Lookup, current, null, null, `${key} dừng giữa chừng lần trước: tra phía ngoài trước, thấy thì ghi done, không thấy mới tạo.`);
  }
  const again = current?.state === OutboundState.Failed ? " (lần trước lỗi, tạo lại)" : "";
  if (input.dry_run) {
    return answer(
      OutboundDecision.Create,
      current,
      DRY_RUN_EXTERNAL_ID,
      record(OutboundState.Done, DRY_RUN_EXTERNAL_ID),
      `Chạy thử ${key}${again}: không gửi ra ngoài, ghi done với mã ${DRY_RUN_EXTERNAL_ID}.`,
    );
  }
  return answer(OutboundDecision.Create, current, null, record(OutboundState.Started, ""), `Tạo ${key}${again}: ghi started trước, gọi API, rồi ghi done kèm mã trả về.`);
}
