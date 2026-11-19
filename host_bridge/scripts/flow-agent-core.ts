/**
 * Pure parts of the Agent Batch EXPERIMENT (Flow spec 8): trial spec, batch prompt, result-to-shot mapping and a few
 * text checks. No browser, no file system, no network; scripts/flow-agent-trial.ts wires them to the real Flow.
 *
 * Copied from the older tool (handover `flow-agent-batch.helper.ts`), where it differs from the spec:
 * - header line and per-shot line format (`compileFlowAgentBatchPrompt`), minus "& 1:1 ref face" (our shots have no
 *   people) and with each shot as a one-key JSON object instead of the tool's six-key JSON;
 * - similarity scoring (`computePromptSimilarityScore`): 1000 for the shot id, 500 for containment, else the share of
 *   the shot's ≥4-letter tokens found in the image prompt; threshold 0.35, then FIFO (`matchGeneratedMediaToBatchTasks`).
 *   One change: the tool also matched a bare `includes(id)`, which a short id can hit by accident; here the bare id
 *   must stand as a whole word.
 */
import { z } from "zod";

/** Spec 8.3 limits (same values as the older tool). */
export const MAX_AGENT_BATCH_SHOTS = 5;
export const MAX_SHOT_LINE_CHARS = 480;
export const MAX_AGENT_BATCH_CHARS = 2800;
export const MAX_AGENT_REFERENCE_CHIPS = 10;
/** Spec 8.4 step 9. */
export const SIMILARITY_THRESHOLD = 0.35;
export const SHOT_ID_SCORE = 1000;
export const CONTAINMENT_SCORE = 500;
/** Tokens shorter than this carry no meaning for similarity (older tool). */
const MIN_TOKEN_LENGTH = 4;

/** Spec 8.4 step 6/8, appendix B. */
export const AGENT_WAIT_TIMEOUT_MS = 150_000;
export const AGENT_POLL_MS = 1_000;
export const LOADING_GRACE_MS = 10_000;
/** Own: at most this many Confirm/Proceed/Generate all clicks per batch (the older tool had no cap). */
export const MAX_CONFIRM_CLICKS = 2;
/** Hard cap for one run: Bắp Đại Ca authorized at most four Sends (four batches, one Send each). */
export const MAX_SENDS_PER_RUN = 4;

/** How the batch prompt writes each shot: one-key JSON per line (older tool) or a plain sentence. */
export const PromptStyle = { JSON: "json", TEXT: "text" } as const;
export type PromptStyleValue = (typeof PromptStyle)[keyof typeof PromptStyle];

/** Agent chat stream (not batchexecute), spec 5.3. */
export const STREAM_CHAT_PATH = "FlowCreationAgentService/StreamChat";
export const UNUSUAL_ACTIVITY_REASON = "PUBLIC_ERROR_UNUSUAL_ACTIVITY";
const UNUSUAL_ACTIVITY_SENTENCE = /we noticed some unusual activity/i;

/** Text a shot prompt must not carry: digits (numbers only come from data files), brackets (break `[SHOT_ID]`), `@`, newlines. */
const FORBIDDEN_PROMPT_CHARS = /[\d[\]@\n\r]/;
const SHOT_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;

export class AgentTrialError extends Error {
  constructor(readonly message_vi: string) {
    super(message_vi);
    this.name = "AgentTrialError";
  }
}

const shotSchema = z.strictObject({
  shotId: z.string().regex(SHOT_ID_PATTERN),
  promptText: z.string().min(1),
  referenceImages: z.array(z.string().min(1)).min(1).max(MAX_AGENT_REFERENCE_CHIPS),
});

const batchSchema = z.strictObject({
  sku: z.string().min(1),
  round: z.number().int().min(1),
  projectKey: z.string().min(1).optional(),
  /** Reuse this Project instead of projects.json (e.g. the Project a stopped attempt just created). */
  projectUrl: z.url().startsWith("https://flow.google.com/project/").optional(),
  restBeforeMs: z.number().int().min(0).max(30 * 60_000).optional(),
  shots: z.array(shotSchema).min(1).max(MAX_AGENT_BATCH_SHOTS),
});

const agentTrialSpecSchema = z.strictObject({
  aspectRatio: z.string().min(1).default("9:16"),
  model: z.string().min(1).default("Nano Banana 2.1"),
  promptStyle: z.enum([PromptStyle.JSON, PromptStyle.TEXT]).default(PromptStyle.JSON),
  batches: z.array(batchSchema).min(1).max(MAX_SENDS_PER_RUN),
});

export type AgentShotSpec = z.infer<typeof shotSchema>;
export type AgentBatchSpec = z.infer<typeof batchSchema>;
export type AgentTrialSpec = z.infer<typeof agentTrialSpecSchema>;

export function parseAgentTrialSpec(raw: unknown): AgentTrialSpec {
  const parsed = agentTrialSpecSchema.safeParse(raw);
  if (!parsed.success) {
    const where = parsed.error.issues.map((issue) => (issue.path.length === 0 ? "(gốc)" : issue.path.join("."))).join(", ");
    throw new AgentTrialError(`File kịch bản Agent sai dạng ở: ${where}.`);
  }
  const ids = parsed.data.batches.flatMap((batch) => batch.shots.map((shot) => shot.shotId));
  const duplicate = ids.find((id, index) => ids.indexOf(id) !== index);
  if (duplicate !== undefined) {
    throw new AgentTrialError(`shotId ${duplicate} bị trùng giữa các cảnh.`);
  }
  return parsed.data;
}

/** The union of a batch's references in first-seen order (one chip set per batch, spec 8.4 step 3). */
export function batchReferences(batch: AgentBatchSpec): string[] {
  const seen: string[] = [];
  for (const shot of batch.shots) {
    for (const reference of shot.referenceImages) {
      if (!seen.includes(reference)) seen.push(reference);
    }
  }
  if (seen.length > MAX_AGENT_REFERENCE_CHIPS) {
    throw new AgentTrialError(`Lô ${batch.sku} có ${seen.length} ảnh tham chiếu; tối đa ${MAX_AGENT_REFERENCE_CHIPS}.`);
  }
  return seen;
}

/** `Nano Banana 2.1` → `nano-banana-2.1`, the model id form the older tool's header used. */
export function modelIdOf(model: string): string {
  return model.trim().toLowerCase().replace(/\s+/g, "-");
}

export interface BatchPromptOptions {
  aspectRatio: string;
  model: string;
  /** Defaults to JSON (the format the earlier trials used). */
  style?: PromptStyleValue;
}

export function batchHeader(shotCount: number, options: BatchPromptOptions): string {
  const head = `Generate ${shotCount} separate ${options.aspectRatio} images (1 image per shot, 1x, ${modelIdOf(options.model)}), STRICT 1:1 CLONE of ref product`;
  return options.style === PromptStyle.TEXT ? `${head}, one image per numbered line, keep each [SHOT_ID]:` : `${head}, VERBATIM JSON [SHOT_ID]:`;
}

export function shotLine(index: number, shot: Pick<AgentShotSpec, "shotId" | "promptText">, style: PromptStyleValue = PromptStyle.JSON): string {
  const tag = `${index + 1}. [SHOT_ID: ${shot.shotId}]`;
  if (style === PromptStyle.TEXT) return `${tag} ${shot.promptText.trim()}`;
  const json = JSON.stringify({ "Scene:": shot.promptText.trim() });
  return `${tag} Shot #${index + 1} (1x): ${json}`;
}

/** Spec 8.2 batch prompt, refusing anything over the spec 8.3 limits instead of truncating. */
export function buildAgentBatchPrompt(shots: readonly Pick<AgentShotSpec, "shotId" | "promptText">[], options: BatchPromptOptions): string {
  if (shots.length === 0 || shots.length > MAX_AGENT_BATCH_SHOTS) {
    throw new AgentTrialError(`Một lô cần 1–${MAX_AGENT_BATCH_SHOTS} cảnh, đang có ${shots.length}.`);
  }
  const lines = shots.map((shot, index) => {
    if (!SHOT_ID_PATTERN.test(shot.shotId)) {
      throw new AgentTrialError(`shotId "${shot.shotId}" không hợp lệ.`);
    }
    if (FORBIDDEN_PROMPT_CHARS.test(shot.promptText)) {
      throw new AgentTrialError(`Prompt của ${shot.shotId} có chữ số, dấu ngoặc vuông, @ hoặc xuống dòng; bỏ chúng đi.`);
    }
    const line = shotLine(index, shot, options.style);
    if (line.length > MAX_SHOT_LINE_CHARS) {
      throw new AgentTrialError(`Dòng của ${shot.shotId} dài ${line.length} ký tự; tối đa ${MAX_SHOT_LINE_CHARS}.`);
    }
    return line;
  });
  const prompt = [batchHeader(shots.length, options), ...lines].join("\n");
  if (prompt.length > MAX_AGENT_BATCH_CHARS) {
    throw new AgentTrialError(`Kịch bản lô dài ${prompt.length} ký tự; tối đa ${MAX_AGENT_BATCH_CHARS}.`);
  }
  return prompt;
}

/** A batch on another Project key than the previous batch starts on a freshly restarted Chrome; the first batch never does. */
export function needsBrowserRestart(previousKey: string | null, nextKey: string): boolean {
  return previousKey !== null && previousKey !== nextKey;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Older tool's similarity between a shot and an image prompt (see file header for the one change). */
export function similarityScore(shot: Pick<AgentShotSpec, "shotId" | "promptText">, candidatePrompt: string): number {
  const candidate = candidatePrompt.toLowerCase();
  const id = shot.shotId.toLowerCase();
  if (candidate.includes(`[shot_id: ${id}]`) || candidate.includes(`shot_id: ${id}`)) {
    return SHOT_ID_SCORE;
  }
  if (new RegExp(`(?:^|[^a-z0-9_-])${escapeRegExp(id)}(?:$|[^a-z0-9_-])`).test(candidate)) {
    return SHOT_ID_SCORE;
  }
  const reference = shot.promptText.toLowerCase().trim();
  if (reference === "" || candidate.trim() === "") {
    return 0;
  }
  if (candidate.includes(reference) || reference.includes(candidate.trim())) {
    return CONTAINMENT_SCORE;
  }
  const tokens = reference.split(/[^a-z0-9_]+/).filter((token) => token.length >= MIN_TOKEN_LENGTH);
  if (tokens.length === 0) {
    return 0;
  }
  const matched = tokens.filter((token) => candidate.includes(token)).length;
  return matched / tokens.length;
}

export const MappedBy = { SHOT_ID: "shot_id", SIMILARITY: "similarity", FIFO: "fifo" } as const;
export type MappedByValue = (typeof MappedBy)[keyof typeof MappedBy];

export interface CandidateImage {
  /** Dedup identity (mediaId, image key or URL); the first candidate with a key wins. */
  key: string;
  prompt: string | null;
}

export interface ShotAssignment<C extends CandidateImage> {
  shotId: string;
  candidate: C;
  mappedBy: MappedByValue;
  score: number;
}

export interface MappingResult<C extends CandidateImage> {
  assignments: ShotAssignment<C>[];
  /** Candidates left over once every shot had its one image. */
  unassigned: C[];
}

/**
 * Spec 8.4 step 9 (older tool's algorithm): dedupe by key; each candidate with a prompt goes to the free shot with the
 * best score if that score is ≥ 0.35; the rest fill free shots in order (FIFO). One image per shot.
 */
export function mapImagesToShots<C extends CandidateImage>(
  shots: readonly Pick<AgentShotSpec, "shotId" | "promptText">[],
  candidates: readonly C[],
): MappingResult<C> {
  const unique: C[] = [];
  const keys = new Set<string>();
  for (const candidate of candidates) {
    if (keys.has(candidate.key)) continue;
    keys.add(candidate.key);
    unique.push(candidate);
  }
  const taken = new Map<string, ShotAssignment<C>>();
  const leftovers: C[] = [];
  for (const candidate of unique) {
    const prompt = candidate.prompt?.trim() ?? "";
    let best: { shotId: string; score: number } | null = null;
    if (prompt !== "") {
      for (const shot of shots) {
        if (taken.has(shot.shotId)) continue;
        const score = similarityScore(shot, prompt);
        if (score > (best?.score ?? 0)) best = { shotId: shot.shotId, score };
      }
    }
    if (best !== null && best.score >= SIMILARITY_THRESHOLD) {
      const mappedBy = best.score >= SHOT_ID_SCORE ? MappedBy.SHOT_ID : MappedBy.SIMILARITY;
      taken.set(best.shotId, { shotId: best.shotId, candidate, mappedBy, score: best.score });
    } else {
      leftovers.push(candidate);
    }
  }
  const unassigned: C[] = [];
  for (const candidate of leftovers) {
    const free = shots.find((shot) => !taken.has(shot.shotId));
    if (free === undefined) {
      unassigned.push(candidate);
      continue;
    }
    taken.set(free.shotId, { shotId: free.shotId, candidate, mappedBy: MappedBy.FIFO, score: 0 });
  }
  const assignments = shots.flatMap((shot) => {
    const assignment = taken.get(shot.shotId);
    return assignment === undefined ? [] : [assignment];
  });
  return { assignments, unassigned };
}

/** True when a response body (any frame, any rpc) carries the unusual-activity reason or sentence. */
export function containsUnusualActivity(body: string): boolean {
  return body.includes(UNUSUAL_ACTIVITY_REASON) || UNUSUAL_ACTIVITY_SENTENCE.test(body);
}

export function isStreamChatUrl(url: string): boolean {
  return url.includes(STREAM_CHAT_PATH);
}

/** Matches of a `{source, flags}` pattern in a text (the page script does the same inside Flow). */
export function countPattern(text: string, pattern: { source: string; flags: string }): number {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  return text.match(new RegExp(pattern.source, flags))?.length ?? 0;
}

/** Spec 8.4 step 8: the Agent turn is over when StreamChat finished with none pending, or a new completion sentence showed. */
export function isTurnComplete(state: { streamCompleted: number; streamPending: number; completionCount: number; completionBaseline: number }): boolean {
  return (state.streamCompleted > 0 && state.streamPending === 0) || state.completionCount > state.completionBaseline;
}

/** Older tool: the first 30 pasted characters prove a synthetic paste landed. */
export const PASTE_PROBE_CHARS = 30;

/**
 * True when the editor holds exactly the batch prompt (whitespace ignored: ProseMirror turns lines into paragraphs).
 * Catches a double paste and a lost one before Send.
 */
export function pastedMatches(editorText: string | null, prompt: string): boolean {
  if (editorText === null) return false;
  const squash = (text: string) => text.replace(/\s+/g, "");
  return squash(editorText) === squash(prompt);
}

/** File extension for a detected image format. */
export function extensionFor(format: "jpeg" | "png" | "webp"): string {
  return format === "jpeg" ? "jpg" : format;
}
