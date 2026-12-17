import { type ApprovalRow, INTAKE_INFO_STAGE, OPEN_APPROVAL_STATE, promptKeyboard } from "./approvals.js";
import { STEP_POST_CHOICE } from "./post-run.js";
import { planTaskCancel } from "./task-cancel.js";
import { isVerdictCommand, planVerdict } from "./verdict.js";
import { type ScheduleSlotRow, SlotKind, SlotState, slotKindOf, slotRunOf } from "./schedule.js";
import {
  DEFAULT_FLOW_RUN,
  RUN_MAX,
  RUN_MIN,
  SKU_STATUS_CANCELLED,
  TASK_TYPES,
  TYPE_LABEL_VI,
  TaskStatus,
  type TaskRow,
  TaskType,
  pickRetryTask,
  runOf,
  summarizeTasks,
} from "./tasks.js";

/**
 * Telegram slash-command routing (LOGIC-1, decision 0008): which path a typed command takes, from the SKU's row.
 * Moved out of the telegram_poller Code node. Pure: the n8n node only gathers the row and sends the reply.
 */

/** Slash commands the bot recognises (spec: Telegram lệnh); the rest are answered "unknown". */
export const KNOWN_COMMANDS = ["intake", "video", "status", "today", "relaunch", "addpage", "retry", "pause", "resume", "resume_flow", "login_flow"] as const;
/** Commands that already do something in P3 (the others reply "not supported yet"). */
const SUPPORTED_REPLY_COMMANDS = ["ping", "status"] as const;

const FLOW_BRIDGE_ORIGIN = "http://host.docker.internal:8790";
export const FLOW_COMMAND_URLS = {
  resume_flow: `${FLOW_BRIDGE_ORIGIN}/flow/resume`,
  login_flow: `${FLOW_BRIDGE_ORIGIN}/flow/open-login`,
} as const;

const STATUS_UNKNOWN_VI = "không rõ";
const STATUS_IMAGES = "images";
const STATUS_BLOCKED = "blocked";
const FIRST_ROUND = 1;
/** `status_before_block` values whose retry goes back to the intake workflow. */
const INTAKE_STEPS: readonly string[] = ["intake", "analyzing", "info_review"];
/** `status_before_block` values whose retry restarts the current image round. */
const IMAGE_STEPS: readonly string[] = ["images", "images_review"];
/** `status_before_block` values whose retry restarts content writing at the current content round. */
const CONTENT_STEPS: readonly string[] = ["content", "content_review"];
/** `status_before_block` whose retry runs the Khmer translation again (P4 Task 11, KM-1). */
const TRANSLATION_STEP = "translating";
/** `status_before_block` values of the posting steps (P5): retry gives the SKU its old status back and launch_runner (every minute) continues from the failed step. */
const LAUNCH_STEPS: readonly string[] = ["scheduled", "launching"];

export interface SkuRow {
  sku?: string;
  status?: string | null;
  status_before_block?: string | null;
  image_round?: number | string | null;
  content_round?: number | string | null;
  last_error?: string | null;
  [column: string]: unknown;
}

export interface RouteCommandInput {
  /** Lower-case command name without the slash. */
  command: string;
  /** Text after the command, already trimmed. */
  arg: string;
  /** Regular expression source from `settings.sku_pattern`. */
  sku_pattern: string;
  /** The `skus` row of the SKU named in `arg`, or null/absent when there is none. */
  sku_row?: SkuRow | null;
  /** `/retry`: the `tasks` rows of the SKU (TSK-1, amend 2026-12-02); absent means none. */
  task_rows?: readonly TaskRow[] | null;
  /**
   * `/prompt`: the `approvals` rows of the SKU (TSK-2): the prompts repeat the keyboard of the one still waiting.
   * `/intake`: the same rows tell whether the SKU's /intake dialog (stage intake_info, INT-3) still waits for an answer.
   */
  approval_rows?: readonly ApprovalRow[] | null;
  /** `/retry`: `schedule_slots` rows; absent (an older poller) skips the waiting-slot check. */
  slot_rows?: readonly Record<string, unknown>[] | null;
  /** `settings.meta_dry_run` as written; only `false` is a real run. */
  meta_dry_run?: unknown;
  /** `settings.launch_lock` as written: `/cancel` refuses a post or camp run launch_runner is posting now (KQT-10). */
  launch_lock?: unknown;
  /** ISO time of the request: `verdict_at` of /win and /fail, the due slots of /cancel (KQT). */
  now?: string;
}

/** Fields the Code node merges into its item; `kind` picks the branch of the `Route kind` switch (retry_translation since P4 Task 11, retry_launch since P5). */
export type RouteCommandResult = { kind: string } & Record<string, unknown>;

const reply = (command: string, extra: Record<string, unknown>): RouteCommandResult => ({ kind: "reply", command, ...extra, supported: true, known: true });

function roundOf(row: SkuRow): number {
  return Number(row.image_round || 0);
}

function routeRetry(arg: string, pattern: RegExp, row: SkuRow | null | undefined): RouteCommandResult {
  const sku = arg.toUpperCase();
  if (!pattern.test(sku)) {
    return reply("retry_bad", { arg });
  }
  if (!row) {
    return reply("retry_missing", { arg: sku });
  }
  const round = roundOf(row);
  if (row.status === STATUS_IMAGES && round === 0) {
    return { kind: "retry_images", sku, start_round: FIRST_ROUND };
  }
  if (row.status === SKU_STATUS_CANCELLED) {
    // TSK-2: Bắp Đại Ca cancelled the default flow: closed, not stuck.
    const text_vi = `Luồng chính của ${sku} đã huỷ (đóng, không kẹt): /retry không chạy lại. Làm tiếp bằng /images ${sku}, /write ${sku} hoặc /post ${sku}.`;
    return reply("retry_cancelled", { arg: sku, text_vi });
  }
  if (row.status !== STATUS_BLOCKED) {
    return reply("retry_not_blocked", { arg: sku, current_status: row.status || STATUS_UNKNOWN_VI });
  }
  const before = String(row.status_before_block ?? "");
  if (INTAKE_STEPS.includes(before) || (before === "" && round === 0)) {
    return { kind: "intake", sku, retry: true };
  }
  if (IMAGE_STEPS.includes(before) || (before === "" && round >= FIRST_ROUND)) {
    return { kind: "retry_images", sku, start_round: Math.max(FIRST_ROUND, round || FIRST_ROUND) };
  }
  if (CONTENT_STEPS.includes(before)) {
    const contentRound = Math.floor(Number(row.content_round || 0));
    return { kind: "retry_content", sku, start_round: Number.isFinite(contentRound) && contentRound >= FIRST_ROUND ? contentRound : FIRST_ROUND };
  }
  if (before === TRANSLATION_STEP) {
    return { kind: "retry_translation", sku };
  }
  if (LAUNCH_STEPS.includes(before)) {
    return { kind: "retry_launch", sku, restore_status: before };
  }
  return reply("retry_unsupported", { arg: sku, status_before_block: before || STATUS_UNKNOWN_VI });
}

/** Which task type a legacy retry runs again (the default flow's steps); `intake` belongs to no task type. */
const LEGACY_RETRY_TYPE: Record<string, TaskType> = {
  retry_images: "images",
  retry_content: "write",
  retry_translation: "write",
  retry_launch: "post",
};
const RUN_ARG_PATTERN = /^\d{1,2}$/;
const capitalize = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1);
const runLabel = (type: TaskType, run: number | null): string => `${TYPE_LABEL_VI[type]} ${String(run ?? 0).padStart(2, "0")}`;

/**
 * Run 01 is the default flow after /intake (Task 5): a retried run 01 goes on through the legacy retry path of its step (same
 * workflow, same folders). Image sets NN >= 02 (/images, Task 7) restart through `retry_image_set`, posts NN >= 02 (/write,
 * Task 8) through `retry_post` / `retry_post_translation`; post runs NN >= 02 (/post, Task 10) through `retry_post_run_ask`
 * (stopped at the choice) or `retry_post_run` (stopped while posting).
 */
function defaultFlowRetry(sku: string, type: TaskType, step: string, startRound: number | null): RouteCommandResult | null {
  const round = Math.max(FIRST_ROUND, startRound ?? FIRST_ROUND);
  if (type === TaskType.Images) {
    return { kind: "retry_images", sku, start_round: round };
  }
  if (type === TaskType.Write) {
    return step === TRANSLATION_STEP ? { kind: "retry_translation", sku } : { kind: "retry_content", sku, start_round: round };
  }
  // Only posting is launch_runner's: a camp (ads) run 01 has its own retry below.
  return type === TaskType.Post && LAUNCH_STEPS.includes(step) ? { kind: "retry_launch", sku, restore_status: step } : null;
}

/** The idea stored in an image task's input (`{"set":2,"idea":"..."}`); anything unreadable is no idea. */
function ideaOf(input: unknown): string {
  try {
    const parsed: unknown = JSON.parse(String(input ?? ""));
    const idea = parsed !== null && typeof parsed === "object" ? (parsed as { idea?: unknown }).idea : undefined;
    return typeof idea === "string" ? idea : "";
  } catch {
    return "";
  }
}

/**
 * Who wrote post NN and its frame warnings, as content_writing kept them on the task input (TXT-4), so a retried translation
 * does not turn the operator's own post into an AI post. Anything missing or malformed reads as an AI post without warnings.
 */
function postSourceOf(input: unknown): { post_source: "ai" | "user"; user_warnings: string[] } {
  try {
    const parsed: unknown = JSON.parse(String(input ?? ""));
    const fields = parsed !== null && typeof parsed === "object" ? (parsed as { post_source?: unknown; user_warnings?: unknown }) : {};
    const warnings = Array.isArray(fields.user_warnings) ? fields.user_warnings.filter((w): w is string => typeof w === "string") : [];
    return { post_source: fields.post_source === "user" ? "user" : "ai", user_warnings: warnings };
  } catch {
    return { post_source: "ai", user_warnings: [] };
  }
}

/** The one fanpage a post run was asked for (`input.fanpages` "a" of `/post SKU a`); null for several or none (every fanpage). */
function singleFanpageOf(input: unknown): string | null {
  try {
    const parsed: unknown = JSON.parse(String(input ?? ""));
    const fanpages = parsed !== null && typeof parsed === "object" ? (parsed as { fanpages?: unknown }).fanpages : undefined;
    const list = typeof fanpages === "string" ? fanpages.split(",").map((item) => item.trim()).filter(Boolean) : [];
    return list.length === 1 ? (list[0] ?? null) : null;
  } catch {
    return null;
  }
}

/** What the poller does after a `retry_task`: `track` sets the task to `restore_status`; `next` is the next route item. */
function retryTaskNext(sku: string, task: TaskRow, restoreStatus: TaskStatus, startRound: number | null): { track: boolean; next: RouteCommandResult } {
  const type = String(task.type ?? "").toLowerCase() as TaskType;
  const run = runOf(task);
  const step = String(task.step ?? "");
  const taskIdText = String(task.task_id ?? "");
  const label = runLabel(type, run);
  const postRun = type === TaskType.Post && run !== null && run > DEFAULT_FLOW_RUN;
  if (postRun && (step === STEP_POST_CHOICE || step === "")) {
    // Post run NN >= 02 (/post, LCH-2, Task 10) stopped at the choice (buttons expired, or a failure before its slots were
    // reserved): post_request asks the post, the video and the mode of the same run again, even behind a busy lane (the run
    // is only queued once the choice is made). The row stays blocked until post_request writes it `waiting` again, so a
    // refusal there (no post ready, no video) leaves it blocked rather than running with nobody asking.
    return { track: false, next: { kind: "retry_post_run_ask", sku, post_run: run, task_id: taskIdText, fanpage: singleFanpageOf(task.input) } };
  }
  if (restoreStatus === TaskStatus.Queued) {
    const text_vi = `${capitalize(label)} của ${sku} xếp hàng sau ${TYPE_LABEL_VI[type]} đang chạy; sẽ chạy lại khi ${TYPE_LABEL_VI[type]} đó xong.`;
    return { track: true, next: reply("retry_task_queued", { arg: sku, task_id: taskIdText, text_vi }) };
  }
  const legacy = run === DEFAULT_FLOW_RUN ? defaultFlowRetry(sku, type, step, startRound) : null;
  if (legacy) {
    return { track: true, next: legacy };
  }
  if (type === TaskType.Images && run !== null && run > DEFAULT_FLOW_RUN) {
    // Image set NN >= 02 (/images, IMG-3, Task 7): image_generation starts set NN again at the task's round.
    return { track: true, next: { kind: "retry_image_set", sku, set: run, task_id: taskIdText, idea: ideaOf(task.input), start_round: Math.max(FIRST_ROUND, startRound ?? FIRST_ROUND) } };
  }
  if (type === TaskType.Write && run !== null && run > DEFAULT_FLOW_RUN) {
    // Post NN >= 02 (/write, TXT-3, Task 8): khmer_translation again when it stopped while translating, otherwise content_writing
    // writes post NN again from the task's round; the skus row is never touched.
    if (step === TRANSLATION_STEP) {
      return { track: true, next: { kind: "retry_post_translation", sku, post: run, task_id: taskIdText, ...postSourceOf(task.input) } };
    }
    return { track: true, next: { kind: "retry_post", sku, post: run, task_id: taskIdText, idea: ideaOf(task.input), start_round: Math.max(FIRST_ROUND, startRound ?? FIRST_ROUND) } };
  }
  if (postRun) {
    // Post run NN >= 02 stopped while posting: back to running is all launch_runner needs (its slots are still reserved and
    // outbound_actions keys `...:NN` keep a retry from posting twice); the poller only replies.
    const text_vi = `🔄 ${capitalize(label)} của ${sku} chạy lại từ bước ${step}: launch_runner (mỗi phút) đăng tiếp các ô giờ còn lại của lượt này.`;
    return { track: true, next: reply("retry_post_run", { arg: sku, task_id: taskIdText, step, text_vi }) };
  }
  if (type === TaskType.Ads) {
    // Camp NN (ADS-1/ADS-2): back to running is all launch_runner needs (the camp slot stays reserved and the outbound_actions
    // keys of the camp keep a retry from creating anything twice); the poller only replies.
    const text_vi = `🔄 ${capitalize(label)} của ${sku} chạy lại từ bước ${step || STATUS_UNKNOWN_VI}: launch_runner (mỗi phút) chạy ô camp đã giữ của lượt này.`;
    return { track: true, next: reply("retry_ads_run", { arg: sku, task_id: taskIdText, step, text_vi }) };
  }
  const text_vi = `${capitalize(label)} của ${sku} kẹt ở bước ${step || STATUS_UNKNOWN_VI}: chưa hỗ trợ /retry tự động cho lượt này (lệnh /images, /write, /post sẽ chạy lại được).`;
  return { track: false, next: reply("retry_task_unsupported", { arg: sku, task_id: taskIdText, step, text_vi }) };
}

/**
 * `/retry SKU [type] [NN]` (TSK-1, amend 2026-12-02): one blocked task → `retry_task`; several → ask which; none → the legacy
 * retry of the `skus` row, kept only when it retries the asked type.
 */
function routeTaskRetry(arg: string, pattern: RegExp, input: RouteCommandInput): RouteCommandResult {
  const [rawSku = "", rawType, rawRun, ...rest] = arg.split(/\s+/).filter((part) => part !== "");
  const sku = rawSku.toUpperCase();
  if (rest.length > 0 || !pattern.test(sku)) {
    return reply("retry_bad", { arg });
  }
  let type: TaskType | null = null;
  if (rawType !== undefined) {
    const wanted = rawType.toLowerCase();
    if (!(TASK_TYPES as readonly string[]).includes(wanted)) {
      return reply("retry_type_bad", { arg: sku, type: rawType, types: [...TASK_TYPES] });
    }
    type = wanted as TaskType;
  }
  let runNo: number | null = null;
  if (rawRun !== undefined) {
    runNo = RUN_ARG_PATTERN.test(rawRun) ? Number(rawRun) : Number.NaN;
    if (!(runNo >= RUN_MIN && runNo <= RUN_MAX)) {
      return reply("retry_bad", { arg });
    }
  }
  const rows = input.task_rows ?? [];
  const pick = pickRetryTask({ sku, type, run_no: runNo, rows });
  if (pick.kind === "task") {
    const { task } = pick;
    const step = retryTaskNext(sku, task, pick.restore_status, pick.start_round);
    const refused = refusedTaskRetry(input, sku, task, step.next);
    return {
      kind: "retry_task",
      sku,
      task_id: String(task.task_id ?? ""),
      type: String(task.type ?? "").toLowerCase(),
      run_no: runOf(task),
      step: String(task.step ?? ""),
      start_round: pick.start_round,
      status_before_block: String(task.status_before_block ?? ""),
      restore_status: pick.restore_status,
      input: String(task.input ?? ""),
      ...(refused ? { track: false, next: refused } : step),
    };
  }
  if (pick.kind === "choose") {
    const text_vi = [`${sku} có ${pick.choices.length} task đang kẹt. Gõ một trong các lệnh:`, ...pick.choices].join("\n");
    return reply("retry_choose", { arg: sku, choices: pick.choices, text_vi });
  }
  const notBlocked = (): RouteCommandResult => {
    const sameRun = rows
      .filter((row) => String(row.sku ?? "").toUpperCase() === sku && String(row.type ?? "").toLowerCase() === type)
      .filter((row) => runNo === null || runOf(row) === runNo);
    const latest = sameRun.sort((a, b) => (runOf(a) ?? 0) - (runOf(b) ?? 0)).at(-1);
    return reply("retry_task_not_blocked", { arg: sku, type, run_no: runNo, current_status: latest ? String(latest.status ?? "") || null : null });
  };
  if (runNo !== null) {
    return notBlocked();
  }
  const legacy = routeRetry(sku, pattern, input.sku_row);
  if (type === null || legacy.kind === "reply" || LEGACY_RETRY_TYPE[legacy.kind] === type) {
    const refused = legacy.kind === "retry_launch" ? noWaitingSlot(input, sku, SlotKind.Post, DEFAULT_FLOW_RUN) : null;
    return refused ?? legacy;
  }
  return notBlocked();
}

/**
 * A posting retry only gives the status back: launch_runner does the work, and only for a slot that still waits (the rule of
 * launch-target: reserved, or dry-run once dry run is off). Without one, say why instead of promising a repost. Null = go on.
 */
function noWaitingSlot(input: RouteCommandInput, sku: string, kind: SlotKind, run: number): RouteCommandResult | null {
  if (!input.slot_rows) {
    return null;
  }
  const dryRun = String(input.meta_dry_run ?? "").trim().toLowerCase() !== "false";
  const own = (input.slot_rows as unknown as readonly ScheduleSlotRow[]).filter((row) => {
    const rowRun = slotRunOf(row);
    return String(row.sku ?? "").toUpperCase() === sku && slotKindOf(row) === kind && rowRun.ok && rowRun.run_no === run;
  });
  if (own.some((row) => row.state === SlotState.Reserved || (row.state === SlotState.DryRun && !dryRun))) {
    return null;
  }
  const again = kind === SlotKind.Ads ? `/ads ${sku}` : `/post ${sku}`;
  const why =
    dryRun && own.some((row) => row.state === SlotState.DryRun)
      ? "ô giờ của lượt này đã chạy thử, mà đang chạy thử (meta_dry_run = true) nên launch_runner không chạy lại ô đó. Bắp Đại Ca tắt meta_dry_run thì ô này chạy thật ngay."
      : "không còn ô giờ nào của lượt này đang chờ.";
  const text_vi = `⚠️ Chưa chạy lại được ${sku}: ${why} Trạng thái giữ nguyên. Mở lượt mới bằng ${again}.`;
  return reply("retry_no_slot", { arg: sku, text_vi });
}

/** The waiting-slot refusal for the step a retried task would take, or null. */
function refusedTaskRetry(input: RouteCommandInput, sku: string, task: TaskRow, next: RouteCommandResult): RouteCommandResult | null {
  const run = runOf(task) ?? DEFAULT_FLOW_RUN;
  if (next.kind === "retry_launch" || next.command === "retry_post_run") {
    return noWaitingSlot(input, sku, SlotKind.Post, run);
  }
  return next.command === "retry_ads_run" ? noWaitingSlot(input, sku, SlotKind.Ads, run) : null;
}

/** True while an /intake dialog question of this SKU (stage intake_info) is still open (INT-3, P6 Task 18). */
function intakeDialogOpen(sku: string, rows: readonly ApprovalRow[]): boolean {
  const field = (value: unknown): string => (value === undefined || value === null ? "" : String(value).trim());
  return rows.some((row) => field(row.sku).toUpperCase() === sku && field(row.stage) === INTAKE_INFO_STAGE && OPEN_APPROVAL_STATE.test(field(row.state)));
}

/** Routes one slash command. The pattern comes from settings, so a bad pattern is the caller's configuration error and throws. */
export function routeCommand(input: RouteCommandInput): RouteCommandResult {
  const pattern = new RegExp(input.sku_pattern);
  const { command, arg } = input;
  if (command === "intake") {
    const sku = arg.toUpperCase();
    if (!pattern.test(sku)) {
      return reply("intake_bad", { arg });
    }
    if (input.sku_row) {
      return reply("intake_exists", { arg: sku, existing_status: input.sku_row.status || STATUS_UNKNOWN_VI });
    }
    if (intakeDialogOpen(sku, input.approval_rows ?? [])) {
      return reply("intake_waiting", {
        arg: sku,
        text_vi: `SKU ${sku} đang chờ trả lời câu hỏi nhập SKU (hộp thoại /intake). Trả lời tin đang chờ, hoặc bấm Huỷ trên tin đó rồi gõ lại /intake ${sku}.`,
      });
    }
    return { kind: "intake", sku };
  }
  if (isVerdictCommand(command)) {
    const planned = planVerdict({ command, arg, pattern, sku_row: input.sku_row, now: input.now ?? "" });
    return planned.kind === "refused" ? reply("verdict_bad", { arg, text_vi: planned.text_vi }) : planned;
  }
  if (command === "cancel") {
    // `/cancel SKU type NN [confirm]` (KQT): ask first, then the Huỷ hẳn path of the task's open review or closing the task.
    const planned = planTaskCancel({
      arg,
      pattern,
      sku_row: input.sku_row,
      task_rows: input.task_rows ?? [],
      approval_rows: input.approval_rows ?? [],
      slot_rows: input.slot_rows ?? [],
      launch_lock: input.launch_lock,
      meta_dry_run: input.meta_dry_run,
      now: input.now ?? "",
    });
    return planned.kind === "refused" ? reply("cancel_refused", { arg, reason: planned.reason, text_vi: planned.text_vi }) : planned;
  }
  if (command === "resume_flow" || command === "login_flow") {
    return { kind: "flow_cmd", command, flow_url: FLOW_COMMAND_URLS[command] };
  }
  if (command === "retry") {
    return routeTaskRetry(arg, pattern, input);
  }
  if (command === "status") {
    // `/status SKU`: the task summary (TSK-1, same text as /logic/task-summary); Build reply in telegram_poller adds the name.
    const sku = arg.toUpperCase();
    const summary = pattern.test(sku) && input.sku_row ? summarizeTasks({ sku, rows: input.task_rows ?? [], sku_row: input.sku_row }) : null;
    return { kind: "reply", command, arg, ...(summary ? { text_vi: summary.text_vi } : {}), supported: true, known: true };
  }
  if (command === "video") {
    // `/video SKU` looks for the video again and asks the schedule (VID-1, P5 Task 4); the SKU's state is checked by video_watch.
    const sku = arg.toUpperCase();
    return pattern.test(sku) ? { kind: "video_watch", sku } : reply("video_bad", { arg });
  }
  if (command === "images") {
    // `/images SKU [idea]` makes a new image set on demand (IMG-3, amend 2026-12-02); the idea is checked by /logic/plan-image-set.
    const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(arg.trim());
    const sku = (match?.[1] ?? "").toUpperCase();
    const idea = (match?.[2] ?? "").replace(/\s+/g, " ").trim();
    return pattern.test(sku) ? { kind: "images", sku, idea } : reply("images_bad", { arg });
  }
  if (command === "write") {
    // `/write SKU [idea]` writes a new post on demand (TXT-3, Task 8); the SKU and the idea are checked by /logic/post-start.
    const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(arg.trim());
    const sku = (match?.[1] ?? "").toUpperCase();
    const idea = (match?.[2] ?? "").replace(/\s+/g, " ").trim();
    return pattern.test(sku) ? { kind: "write", sku, idea } : reply("write_bad", { arg });
  }
  if (command === "post") {
    // `/post SKU [fanpage]` posts again or posts a new post (LCH-2, Task 10); the fanpage is checked by /logic/post-run-start.
    const [rawSku = "", rawFanpage, ...rest] = arg.split(/\s+/).filter((part) => part !== "");
    const sku = rawSku.toUpperCase();
    return pattern.test(sku) && rest.length === 0 ? { kind: "post", sku, fanpage: rawFanpage ? rawFanpage.toLowerCase() : null } : reply("post_bad", { arg });
  }
  if (command === "ads") {
    // `/ads SKU` advertises one posted post (ADS-2, P6 Task 14); the posts and the camp schedule are asked by ads_request.
    const [rawSku = "", ...rest] = arg.split(/\s+/).filter((part) => part !== "");
    const sku = rawSku.toUpperCase();
    return pattern.test(sku) && rest.length === 0 ? { kind: "ads", sku } : reply("ads_bad", { arg });
  }
  if (command === "prompt") {
    // `/prompt SKU [image no]` sends the image prompts of the SKU's latest set (IMG-4, amend 2026-12-02).
    const [rawSku = "", rawImage, ...rest] = arg.split(/\s+/).filter((part) => part !== "");
    const sku = rawSku.toUpperCase();
    const imageNo = rawImage === undefined ? null : Number(rawImage);
    const imageOk = imageNo === null || (/^\d+$/.test(rawImage ?? "") && imageNo >= 1);
    if (!pattern.test(sku) || !imageOk || rest.length > 0) {
      return reply("prompt_bad", { arg });
    }
    // TSK-2: the last prompt message repeats the buttons of the set 01 review still waiting, if any.
    const keyboard = promptKeyboard({ sku, rows: input.approval_rows ?? [] });
    return { kind: "prompt", sku, image_no: imageNo, ...(keyboard ?? {}) };
  }
  return {
    kind: "reply",
    command,
    arg,
    supported: (SUPPORTED_REPLY_COMMANDS as readonly string[]).includes(command),
    known: (KNOWN_COMMANDS as readonly string[]).includes(command),
  };
}
