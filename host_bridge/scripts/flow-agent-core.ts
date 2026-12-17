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
import {
  AgentPromptError,
  type BatchPromptOptions,
  batchHeader,
  buildAgentBatchPrompt as buildProductionBatchPrompt,
  MAX_AGENT_BATCH_CHARS,
  MAX_AGENT_BATCH_SHOTS,
  MAX_AGENT_REFERENCE_CHIPS,
  MAX_SHOT_LINE_CHARS,
  modelIdOf,
  PromptStyle,
  type PromptStyleValue,
  SHOT_ID_PATTERN,
  shotLine,
} from "../src/flow/agent/prompt.js";
import { PASTE_PROBE_CHARS } from "../src/flow/driver/agent.js";

/** Spec 8.3 limits, prompt format and paste probe: owned by production code since P1 Task 14, re-exported for the trial. */
export {
  type BatchPromptOptions,
  batchHeader,
  MAX_AGENT_BATCH_CHARS,
  MAX_AGENT_BATCH_SHOTS,
  MAX_AGENT_REFERENCE_CHIPS,
  MAX_SHOT_LINE_CHARS,
  modelIdOf,
  PASTE_PROBE_CHARS,
  PromptStyle,
  type PromptStyleValue,
  shotLine,
};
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

/** Agent chat stream (not batchexecute), spec 5.3. */
export const STREAM_CHAT_PATH = "FlowCreationAgentService/StreamChat";
export const UNUSUAL_ACTIVITY_REASON = "PUBLIC_ERROR_UNUSUAL_ACTIVITY";
const UNUSUAL_ACTIVITY_SENTENCE = /we noticed some unusual activity/i;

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
  /** Length experiment only: raises the 480 / 2800 caps for this trial run. Production keeps the constants. */
  limits: z
    .strictObject({
      maxLineChars: z.number().int().min(MAX_SHOT_LINE_CHARS).max(4000),
      maxBatchChars: z.number().int().min(MAX_AGENT_BATCH_CHARS).max(8000),
    })
    .optional(),
  batches: z.array(batchSchema).min(1).max(MAX_SENDS_PER_RUN),
});

export type AgentShotSpec = z.infer<typeof shotSchema>;
export type AgentBatchSpec = z.infer<typeof batchSchema>;
export type AgentTrialSpec = z.infer<typeof agentTrialSpecSchema>;

/** Prompt options of a trial run: the spec's header fields plus its optional length experiment. */
export function trialPromptOptions(spec: AgentTrialSpec): BatchPromptOptions {
  return {
    aspectRatio: spec.aspectRatio,
    model: spec.model,
    style: spec.promptStyle,
    ...(spec.limits === undefined ? {} : { maxLineChars: spec.limits.maxLineChars, maxBatchChars: spec.limits.maxBatchChars }),
  };
}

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

/**
 * Spec 8.2 batch prompt: the production builder (src/flow/agent/prompt.ts), its typed errors turned into this
 * script's AgentTrialError so the trial reports them as before.
 */
export function buildAgentBatchPrompt(shots: readonly Pick<AgentShotSpec, "shotId" | "promptText">[], options: BatchPromptOptions): string {
  try {
    return buildProductionBatchPrompt(shots, options);
  } catch (error) {
    if (error instanceof AgentPromptError) throw new AgentTrialError(error.message_vi);
    throw error;
  }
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
