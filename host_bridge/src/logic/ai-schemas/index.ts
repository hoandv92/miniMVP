import { type BriefContext, validateBrief } from "./brief.js";
import type { AiIssue } from "./common.js";
import { type DraftsContext, validateDrafts } from "./drafts.js";
import { type QuickRepliesContext, validateQuickReplies } from "./quick-replies.js";
import { type ScoresContext, validateScores } from "./scores.js";
import { type ScriptContext, validateScript } from "./script.js";
import { type TranslationContext, validateTranslation } from "./translation.js";

export type { BriefContext } from "./brief.js";
export type { AiIssue } from "./common.js";
export type { DraftsContext } from "./drafts.js";
export type { QuickRepliesContext } from "./quick-replies.js";
export type { ScoresContext } from "./scores.js";
export type { ScriptContext } from "./script.js";
export type { TranslationContext } from "./translation.js";

/** Context a validator may need; each schema reads the parts it understands. */
export type AiContext = BriefContext & ScriptContext & ScoresContext & DraftsContext & QuickRepliesContext & TranslationContext;

export interface AiValidation {
  ok: boolean;
  errors: AiIssue[];
}

const VALIDATORS: Record<string, (payload: unknown, context: AiContext) => AiIssue[]> = {
  brief: validateBrief,
  script: validateScript,
  scores: validateScores,
  drafts: validateDrafts,
  quick_replies: validateQuickReplies,
  translation: validateTranslation,
};

export const KNOWN_SCHEMAS: readonly string[] = Object.keys(VALIDATORS);

/** Dispatches to the validator of `schema` (docs/contracts/ai_calls.md). Unknown schemas fail instead of passing silently. */
export function validateAi(schema: string, payload: unknown, context: AiContext = {}): AiValidation {
  const validator = VALIDATORS[schema];
  if (!validator) {
    return {
      ok: false,
      errors: [
        {
          code: "SCHEMA_UNKNOWN",
          path: "",
          message_vi: `Schema "${schema}" chưa có bộ kiểm trong host_bridge.`,
          action_vi: `Dùng một trong: ${KNOWN_SCHEMAS.join(", ")}.`,
        },
      ],
    };
  }
  const errors = validator(payload, context);
  return { ok: errors.length === 0, errors };
}
