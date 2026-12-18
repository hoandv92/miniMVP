/**
 * Agent batch prompt (Flow spec 8.2/8.3, FLW-3 amended 2026-11-19). Pure: no browser, no file system.
 *
 * The format is the one that ran 20/20 in the Agent JSON trial (docs/runbook/flow-trial.md): a header line, then one
 * line per shot `N. [SHOT_ID: <id>] Shot #N (1x): {"Scene:":"<scene>"}` (JSON style, default) or
 * `N. [SHOT_ID: <id>] <scene>` (text style, not run on the real Flow yet). Anything over a limit is refused, never cut.
 * Scene text carries no digits (numbers only ever come from data files), no square brackets (they would break the
 * `[SHOT_ID]` key), no `@` (Flow's mention popup) and no line break (one shot per line).
 */

/** Spec 8.3 limits (same values as the older tool and the trial). */
export const MAX_AGENT_BATCH_SHOTS = 5;
export const MAX_SHOT_LINE_CHARS = 850;
export const MAX_AGENT_BATCH_CHARS = 2800;
export const MAX_AGENT_REFERENCE_CHIPS = 10;

/** How each shot line is written: one-key JSON (default, proven) or a plain sentence. */
export const PromptStyle = { JSON: "json", TEXT: "text" } as const;
export type PromptStyleValue = (typeof PromptStyle)[keyof typeof PromptStyle];

/** The `[SHOT_ID]` mapping key: a letter, then letters, digits, `_` or `-`, at most 32 characters. */
export const SHOT_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const FORBIDDEN_SCENE_CHARS = /[\d[\]@\n\r]/;
/** Key of the one-key JSON object of a shot line (with the colon, as the trial sent it). */
const SCENE_KEY = "Scene:";
const LINE_BREAK = "\n";

export enum AgentPromptErrorCode {
  BatchSize = "AGENT_BATCH_SIZE",
  ShotIdInvalid = "AGENT_SHOT_ID_INVALID",
  ShotIdDuplicate = "AGENT_SHOT_ID_DUPLICATE",
  SceneEmpty = "AGENT_SCENE_EMPTY",
  SceneForbiddenChars = "AGENT_SCENE_FORBIDDEN_CHARS",
  ShotLineTooLong = "AGENT_SHOT_LINE_TOO_LONG",
  BatchTooLong = "AGENT_BATCH_TOO_LONG",
  HeaderInvalid = "AGENT_HEADER_INVALID",
}

export class AgentPromptError extends Error {
  constructor(
    readonly code: AgentPromptErrorCode,
    readonly message_vi: string,
    readonly action_vi: string,
  ) {
    super(code);
    this.name = "AgentPromptError";
  }
}

const NOTHING_SENT = "Chưa có gì được gửi sang Flow.";

export interface AgentShot {
  shotId: string;
  promptText: string;
}

export interface BatchPromptOptions {
  aspectRatio: string;
  model: string;
  /** Defaults to JSON. */
  style?: PromptStyleValue;
  /** EXPERIMENT ONLY (scripts/flow-agent-trial.ts): replaces MAX_SHOT_LINE_CHARS. Production never sets it. */
  maxLineChars?: number;
  /** EXPERIMENT ONLY: replaces MAX_AGENT_BATCH_CHARS. Production never sets it. */
  maxBatchChars?: number;
}

/** `Nano Banana 2.1` → `nano-banana-2.1`, the model id form the older tool's header used. */
export function modelIdOf(model: string): string {
  return model.trim().toLowerCase().replace(/\s+/g, "-");
}

export function batchHeader(shotCount: number, options: BatchPromptOptions): string {
  const head = `Generate ${shotCount} separate ${options.aspectRatio.trim()} images (1 image per shot, 1x, ${modelIdOf(options.model)}), STRICT 1:1 CLONE of ref product`;
  return options.style === PromptStyle.TEXT ? `${head}, one image per numbered line, keep each [SHOT_ID]:` : `${head}, VERBATIM JSON [SHOT_ID]:`;
}

export function shotLine(index: number, shot: AgentShot, style: PromptStyleValue = PromptStyle.JSON): string {
  const tag = `${index + 1}. [SHOT_ID: ${shot.shotId}]`;
  if (style === PromptStyle.TEXT) return `${tag} ${shot.promptText.trim()}`;
  return `${tag} Shot #${index + 1} (1x): ${JSON.stringify({ [SCENE_KEY]: shot.promptText.trim() })}`;
}

function checkShot(shot: AgentShot, seen: Set<string>): void {
  if (!SHOT_ID_PATTERN.test(shot.shotId)) {
    throw new AgentPromptError(
      AgentPromptErrorCode.ShotIdInvalid,
      `Mã cảnh "${shot.shotId}" không hợp lệ cho lô Agent.`,
      `Đặt mã cảnh bắt đầu bằng chữ cái, chỉ gồm chữ, số, "_" hoặc "-", tối đa 32 ký tự. ${NOTHING_SENT}`,
    );
  }
  if (seen.has(shot.shotId)) {
    throw new AgentPromptError(
      AgentPromptErrorCode.ShotIdDuplicate,
      `Mã cảnh ${shot.shotId} xuất hiện hai lần trong cùng một lô Agent; ảnh sẽ không ghép được về đúng cảnh.`,
      `Đổi mã cảnh cho khác nhau rồi chạy lại. ${NOTHING_SENT}`,
    );
  }
  seen.add(shot.shotId);
  if (shot.promptText.trim() === "") {
    throw new AgentPromptError(
      AgentPromptErrorCode.SceneEmpty,
      `Câu cảnh của ${shot.shotId} đang trống.`,
      `Viết lại câu cảnh cho ${shot.shotId} rồi chạy lại. ${NOTHING_SENT}`,
    );
  }
  if (FORBIDDEN_SCENE_CHARS.test(shot.promptText)) {
    throw new AgentPromptError(
      AgentPromptErrorCode.SceneForbiddenChars,
      `Câu cảnh của ${shot.shotId} có chữ số, dấu ngoặc vuông, @ hoặc xuống dòng.`,
      `Bỏ các ký tự đó khỏi câu cảnh (số liệu chỉ lấy từ file dữ liệu, không nằm trong prompt), rồi chạy lại. ${NOTHING_SENT}`,
    );
  }
}

/**
 * Spec 8.2 batch prompt for 1–5 shots. Throws a typed AgentPromptError instead of truncating anything; validates
 * everything before building, so nothing reaches Flow on a bad batch.
 */
export function buildAgentBatchPrompt(shots: readonly AgentShot[], options: BatchPromptOptions): string {
  if (shots.length === 0 || shots.length > MAX_AGENT_BATCH_SHOTS) {
    throw new AgentPromptError(
      AgentPromptErrorCode.BatchSize,
      `Một lô Agent cần 1–${MAX_AGENT_BATCH_SHOTS} cảnh, đang có ${shots.length}.`,
      `Chia cảnh thành các lô tối đa ${MAX_AGENT_BATCH_SHOTS} cảnh rồi chạy lại. ${NOTHING_SENT}`,
    );
  }
  if (options.aspectRatio.trim() === "" || modelIdOf(options.model) === "") {
    throw new AgentPromptError(
      AgentPromptErrorCode.HeaderInvalid,
      "Lô Agent thiếu tỉ lệ khung hoặc tên model.",
      `Kiểm tỉ lệ khung và model trong settings của job rồi chạy lại. ${NOTHING_SENT}`,
    );
  }
  const seen = new Set<string>();
  const lines = shots.map((shot, index) => {
    checkShot(shot, seen);
    const line = shotLine(index, shot, options.style);
    const maxLine = options.maxLineChars ?? MAX_SHOT_LINE_CHARS;
    if (line.length > maxLine) {
      throw new AgentPromptError(
        AgentPromptErrorCode.ShotLineTooLong,
        `Dòng của cảnh ${shot.shotId} dài ${line.length} ký tự; tối đa ${maxLine}.`,
        `Rút gọn câu cảnh của ${shot.shotId} (prompt dài gây cảnh báo bất thường trên Flow), rồi chạy lại. ${NOTHING_SENT}`,
      );
    }
    return line;
  });
  const prompt = [batchHeader(shots.length, options), ...lines].join(LINE_BREAK);
  const maxBatch = options.maxBatchChars ?? MAX_AGENT_BATCH_CHARS;
  if (prompt.length > maxBatch) {
    throw new AgentPromptError(
      AgentPromptErrorCode.BatchTooLong,
      `Kịch bản lô Agent dài ${prompt.length} ký tự; tối đa ${maxBatch}.`,
      `Rút gọn câu cảnh hoặc chia lô nhỏ hơn rồi chạy lại. ${NOTHING_SENT}`,
    );
  }
  return prompt;
}
