/**
 * Telegram slash-command routing (LOGIC-1, decision 0008): which path a typed command takes, from the SKU's row.
 * Moved out of the telegram_poller Code node. Pure: the n8n node only gathers the row and sends the reply.
 */

/** Slash commands the bot recognises (spec: Telegram lệnh); the rest are answered "unknown". */
export const KNOWN_COMMANDS = ["intake", "video", "status", "today", "win", "fail", "relaunch", "addpage", "retry", "pause", "resume", "resume_flow", "login_flow"] as const;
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
    return { kind: "intake", sku };
  }
  if (command === "resume_flow" || command === "login_flow") {
    return { kind: "flow_cmd", command, flow_url: FLOW_COMMAND_URLS[command] };
  }
  if (command === "retry") {
    return routeRetry(arg, pattern, input.sku_row);
  }
  if (command === "video") {
    // `/video SKU` looks for the video again and asks the schedule (VID-1, P5 Task 4); the SKU's state is checked by video_watch.
    const sku = arg.toUpperCase();
    return pattern.test(sku) ? { kind: "video_watch", sku } : reply("video_bad", { arg });
  }
  if (command === "prompt") {
    // `/prompt SKU [image no]` sends the image prompts of the SKU's latest set (IMG-4, amend 2026-12-02).
    const [rawSku = "", rawImage, ...rest] = arg.split(/\s+/).filter((part) => part !== "");
    const sku = rawSku.toUpperCase();
    const imageNo = rawImage === undefined ? null : Number(rawImage);
    const imageOk = imageNo === null || (/^\d+$/.test(rawImage ?? "") && imageNo >= 1);
    return pattern.test(sku) && imageOk && rest.length === 0 ? { kind: "prompt", sku, image_no: imageNo } : reply("prompt_bad", { arg });
  }
  return {
    kind: "reply",
    command,
    arg,
    supported: (SUPPORTED_REPLY_COMMANDS as readonly string[]).includes(command),
    known: (KNOWN_COMMANDS as readonly string[]).includes(command),
  };
}
