/**
 * Splits the pending shots of an Agent job into Sends (FLW-3 amended 2026-11-19, Task 16). Pure.
 *
 * Rules, in shot order (consecutive shots only, so the manifest order holds):
 * - at most `batchSize` shots per batch (`settings.flow_agent_batch_size`, default 3: a set of 6 runs as 3 + 3);
 * - one aspect ratio per batch (Settings are applied once per Send);
 * - one reference set per batch: every chip on the composer applies to every shot of the Send, so shots with other
 *   references never share a batch;
 * - the batch prompt stays within the prompt builder's limits (2,800 characters): a shot that would push it over
 *   starts the next batch. A shot that does not fit even alone is rejected with the builder's Vietnamese error.
 */
import type { ShotError } from "../store/manifest.js";
import { type AgentShot, AgentPromptError, buildAgentBatchPrompt, type PromptStyleValue } from "./prompt.js";

export interface PlannedShot extends AgentShot {
  /** The shot's effective aspect ratio (shot, else job default). */
  aspectRatio: string;
  /** Validated absolute reference paths, in chip order. */
  references: readonly string[];
}

export interface BatchPlanOptions {
  batchSize: number;
  model: string;
  style?: PromptStyleValue;
}

export interface RejectedShot {
  shotId: string;
  error: ShotError;
}

export interface BatchPlan {
  batches: PlannedShot[][];
  /** Shots that cannot be sent in any batch (their prompt does not fit even alone). */
  rejected: RejectedShot[];
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** The builder's refusal for this batch, or null when it builds. */
function refusal(batch: readonly PlannedShot[], options: BatchPlanOptions): AgentPromptError | null {
  const first = batch[0];
  if (first === undefined) return null;
  try {
    buildAgentBatchPrompt(batch, { aspectRatio: first.aspectRatio, model: options.model, style: options.style });
    return null;
  } catch (error) {
    if (error instanceof AgentPromptError) return error;
    throw error;
  }
}

function canJoin(batch: readonly PlannedShot[], shot: PlannedShot, options: BatchPlanOptions): boolean {
  const first = batch[0];
  if (first === undefined || batch.length >= options.batchSize) return false;
  if (first.aspectRatio !== shot.aspectRatio || !sameList(first.references, shot.references)) return false;
  return refusal([...batch, shot], options) === null;
}

export function planAgentBatches(shots: readonly PlannedShot[], options: BatchPlanOptions): BatchPlan {
  const batches: PlannedShot[][] = [];
  const rejected: RejectedShot[] = [];
  let current: PlannedShot[] = [];
  for (const shot of shots) {
    if (canJoin(current, shot, options)) {
      current.push(shot);
      continue;
    }
    const alone = refusal([shot], options);
    if (alone !== null) {
      rejected.push({ shotId: shot.shotId, error: { code: alone.code, message_vi: alone.message_vi, action_vi: alone.action_vi } });
      continue;
    }
    if (current.length > 0) batches.push(current);
    current = [shot];
  }
  if (current.length > 0) batches.push(current);
  return { batches, rejected };
}
