/**
 * logic/* routes (docs/contracts/host_bridge_api.md): pure text parsers for Telegram replies.
 * A parser finding mistakes in the text still answers 200 with `errors`; only a wrong body shape is 400.
 */
import { listInboxSkus } from "../files/inbox-list.js";
import { menuRoute } from "../logic/menu-route.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { readJsonObject } from "../http/body.js";
import { ApiError, ErrorCode, HttpStatus, sendJson } from "../http/errors.js";
import { MAX_SKU_LENGTH, skuPatternSchema } from "../http/schemas.js";
import { parseEdits } from "../logic/edits.js";
import { parseFeedback } from "../logic/feedback.js";
import { parseProductInfo } from "../logic/product-info.js";
import { validateAi } from "../logic/ai-schemas/index.js";
import { mergeBrief } from "../logic/brief.js";
import { routeCommand } from "../logic/commands.js";
import { nextRound, resolveImageSettings, restoreRound, roundNote } from "../logic/image-rounds.js";
import { pickFlowModels } from "../logic/flow-models.js";
import { clearWrists } from "../logic/outfit.js";
import { anchorShots } from "../logic/scale-anchor.js";
import { buildRetryPrompt, parseAiReply } from "../logic/ai-reply.js";
import { decideFlowPoll } from "../logic/flow-poll.js";
import { checkIntakeInput, checkRoundInput } from "../logic/inputs.js";
import { buildRoundContext, matchRoundFiles } from "../logic/round-context.js";
import { ideaHint, planImageSet, startImageSet } from "../logic/image-set.js";
import { pickScenes } from "../logic/scenes.js";
import { planScoringBatches } from "../logic/score-batches.js";
import { PostLayout, checkPost } from "../logic/post-check.js";
import { OPENING_HISTORY_DAYS, checkOpening } from "../logic/opening.js";
import { POST_TYPES, pickPostTypes } from "../logic/post-types.js";
import { checkUserPost } from "../logic/user-post.js";
import { appendSku, fillTemplates } from "../logic/templates.js";
import { checkKhmer } from "../logic/khmer-check.js";
import { pickVideo } from "../logic/video.js";
import { AdMetaOp, adDryRunFile, adMetaReply, adsFinish } from "../logic/ads-meta.js";
import { type AdPlan, adNames, adPlan, checkBudget, decideAdStep } from "../logic/ads.js";
import { campScheduleOfChoice, scheduleChoice, videoChoiceButtons, videoWatchTargets } from "../logic/video-watch.js";
import { ScheduleMode, SlotKind, SlotState, dueSlots, planSlots } from "../logic/schedule.js";
import { decideOutbound } from "../logic/outbound.js";
import { FeedPurpose, MetaStep, PostKind, SubStage, launchFinish, launchInputs, launchTarget, metaReply, planLaunch } from "../logic/launch.js";
import { campAfterPost, campFinish, campPostRef } from "../logic/camp.js";
import { pancakePlan } from "../logic/pancake.js";
import { PancakeOp, pancakeReply } from "../logic/pancake-reply.js";
import { adsChoices, adsStart } from "../logic/ads-run.js";
import { IntakeField, intakeInfoAnswer, intakeInfoFile, intakeInfoNext } from "../logic/intake-info.js";
import { buildDraftsContext, checkContentInput, checkDrafts, nextContentRound } from "../logic/content-flow.js";
import { buildKhmerResults, checkKhmerInput, khmerFanpageInputs } from "../logic/khmer-flow.js";
import { planApprovalCancel } from "../logic/approvals.js";
import { taskAlive } from "../logic/task-cancel.js";
import { routeCallback } from "../logic/telegram-callback.js";
import { RUN_MAX, RUN_MIN, TASK_TYPES, nextQueuedTask, nextRunNo, startTask, summarizeTasks, trackTasks } from "../logic/tasks.js";
import { startPost } from "../logic/post-start.js";
import { checkPostRun, postRunChoices, startPostRun } from "../logic/post-run.js";
import { FIRST_VERSION, MAX_VERSION, versionPaths } from "../files/versions.js";

export const ROUTE_LOGIC_PARSE_FEEDBACK = "/logic/parse-feedback";
export const ROUTE_LOGIC_PARSE_EDITS = "/logic/parse-edits";
export const ROUTE_LOGIC_PARSE_PRODUCT_INFO = "/logic/parse-product-info";
export const ROUTE_LOGIC_MERGE_BRIEF = "/logic/merge-brief";
export const ROUTE_LOGIC_VALIDATE_AI = "/logic/validate-ai";
export const ROUTE_LOGIC_PICK_SCENES = "/logic/pick-scenes";
/** Scenes and idea hint of a new image set (IMG-3, amend 2026-12-02). */
export const ROUTE_LOGIC_PLAN_IMAGE_SET = "/logic/plan-image-set";
/** `/images SKU [idea]` (IMG-3, Task 7): checks, fresh scenes and the `images` NN task to open. */
export const ROUTE_LOGIC_IMAGE_SET_START = "/logic/image-set-start";
/** `/write SKU [idea]` (TXT-3, Task 8): checks and the `write` NN task to open. */
export const ROUTE_LOGIC_POST_START = "/logic/post-start";
/** `/post SKU [fanpage]` (LCH-2, Task 9): run NN, fanpages and candidate posts; the choice buttons; the chosen combination. */
export const ROUTE_LOGIC_POST_RUN_START = "/logic/post-run-start";
export const ROUTE_LOGIC_POST_RUN_CHOICES = "/logic/post-run-choices";
export const ROUTE_LOGIC_POST_RUN_CHECK = "/logic/post-run-check";
export const ROUTE_LOGIC_ROUTE_COMMAND = "/logic/route-command";
export const ROUTE_LOGIC_IMAGE_SETTINGS = "/logic/image-settings";
export const ROUTE_LOGIC_NEXT_ROUND = "/logic/next-round";
/** Reminder / last-round line of the image review message (IMG-4). */
export const ROUTE_LOGIC_ROUND_NOTE = "/logic/round-note";
/** How a round's images are split into scoring batches (NOUP-10). */
export const ROUTE_LOGIC_SCORE_BATCHES = "/logic/score-batches";
export const ROUTE_LOGIC_RESTORE_ROUND = "/logic/restore-round";
export const ROUTE_LOGIC_ROUND_CONTEXT = "/logic/round-context";
/** ANC-3: adds the scale anchor photo and sentence to the shots with a person of a Flow job. */
export const ROUTE_LOGIC_ANCHOR_SHOTS = "/logic/anchor-shots";
/** FMS-2: the Flow model a SKU's job starts on and its fallback. */
export const ROUTE_LOGIC_PICK_FLOW_MODEL = "/logic/pick-flow-model";
export const ROUTE_LOGIC_CHECK_INTAKE_INPUT = "/logic/check-intake-input";
export const ROUTE_LOGIC_FLOW_POLL_DECISION = "/logic/flow-poll-decision";
export const ROUTE_LOGIC_PARSE_AI_REPLY = "/logic/parse-ai-reply";
export const ROUTE_LOGIC_BUILD_RETRY_PROMPT = "/logic/build-retry-prompt";
export const ROUTE_LOGIC_CHECK_ROUND_INPUT = "/logic/check-round-input";
export const ROUTE_LOGIC_MATCH_ROUND_FILES = "/logic/match-round-files";
export const ROUTE_LOGIC_CHECK_POST = "/logic/check-post";
export const ROUTE_LOGIC_CHECK_USER_POST = "/logic/check-user-post";
/** Which video a SKU posts with (VID-1, P5 Task 1). */
export const ROUTE_LOGIC_PICK_VIDEO = "/logic/pick-video";
/** video_watch: SKUs to look at, video buttons, the schedule question (VID-1, SCH-1, P5 Task 4). */
export const ROUTE_LOGIC_VIDEO_TARGETS = "/logic/video-targets";
export const ROUTE_LOGIC_VIDEO_BUTTONS = "/logic/video-buttons";
export const ROUTE_LOGIC_SCHEDULE_CHOICE = "/logic/schedule-choice";
export const ROUTE_LOGIC_CAMP_SCHEDULE = "/logic/camp-schedule";
/** ADS-1, AD-1 (P6 Task 7): camp, ad set, ad and template names; the daily budget under the cap. */
export const ROUTE_LOGIC_AD_NAMES = "/logic/ad-names";
export const ROUTE_LOGIC_CHECK_BUDGET = "/logic/check-budget";
/** P6 Task 8: camp, ad set, creative and ad parameters of one post on one fanpage. */
export const ROUTE_LOGIC_AD_PLAN = "/logic/ad-plan";
/** P6 Task 9: dedupe + exact-name lookup of the camp steps (message template, camp, ad set, ad). */
export const ROUTE_LOGIC_AD_STEP = "/logic/ad-step";
/** P6 Task 10 (meta_ads): one Meta answer of a camp step (post check, list page, creation), and the dry-run file. */
export const ROUTE_LOGIC_AD_META_REPLY = "/logic/ad-meta-reply";
export const ROUTE_LOGIC_AD_DRY_RUN = "/logic/ad-dry-run";
export const ROUTE_LOGIC_ADS_FINISH = "/logic/ads-finish";
/** Posting slots: reserve (next day / now) and catch-up (SCH-1, P5 Task 3). */
export const ROUTE_LOGIC_PLAN_SLOTS = "/logic/plan-slots";
export const ROUTE_LOGIC_DUE_SLOTS = "/logic/due-slots";
/** Outbound dedupe: create, skip or look up first (LCH-1, P5 Task 5). */
export const ROUTE_LOGIC_DECIDE_OUTBOUND = "/logic/decide-outbound";
/** launch_runner: slot to post, inputs, plan, Meta answers, end of a launch (SCH-1, LCH-1, P5 Task 8). */
export const ROUTE_LOGIC_LAUNCH_TARGET = "/logic/launch-target";
export const ROUTE_LOGIC_LAUNCH_INPUTS = "/logic/launch-inputs";
export const ROUTE_LOGIC_LAUNCH_PLAN = "/logic/launch-plan";
export const ROUTE_LOGIC_META_REPLY = "/logic/meta-reply";
export const ROUTE_LOGIC_LAUNCH_FINISH = "/logic/launch-finish";
/** ADS-1 (P6 Task 12): the camp of run 01 after its post, the post of a camp slot, the camp slot after meta_ads. */
export const ROUTE_LOGIC_CAMP_AFTER_POST = "/logic/camp-after-post";
export const ROUTE_LOGIC_CAMP_POST_REF = "/logic/camp-post-ref";
export const ROUTE_LOGIC_ADS_CHOICES = "/logic/ads-choices";
export const ROUTE_LOGIC_ADS_START = "/logic/ads-start";
/** INT-3: the /intake dialog (next question or summary, one reply, the confirmed product_info.txt). */
export const ROUTE_LOGIC_INTAKE_INFO_NEXT = "/logic/intake-info-next";
export const ROUTE_LOGIC_INTAKE_INFO_ANSWER = "/logic/intake-info-answer";
export const ROUTE_LOGIC_INTAKE_INFO_FILE = "/logic/intake-info-file";
export const ROUTE_LOGIC_CAMP_FINISH = "/logic/camp-finish";
/** PCK-1 (P7 Task 2): the /SKU quick reply of the first post of a SKU on a fanpage. */
export const ROUTE_LOGIC_PANCAKE_PLAN = "/logic/pancake-plan";
/** PCK-1 (P7 Task 3): one Pancake answer (find, upload, build, save) read as a decision. */
export const ROUTE_LOGIC_PANCAKE_REPLY = "/logic/pancake-reply";
export const ROUTE_LOGIC_CHECK_OPENING = "/logic/check-opening";
export const ROUTE_LOGIC_PICK_POST_TYPES = "/logic/pick-post-types";
export const ROUTE_LOGIC_FILL_TEMPLATES = "/logic/fill-templates";
export const ROUTE_LOGIC_CHECK_KHMER = "/logic/check-khmer";
export const ROUTE_LOGIC_APPEND_SKU = "/logic/append-sku";
export const ROUTE_LOGIC_CHECK_CONTENT_INPUT = "/logic/check-content-input";
export const ROUTE_LOGIC_NEXT_CONTENT_ROUND = "/logic/next-content-round";
export const ROUTE_LOGIC_DRAFTS_CONTEXT = "/logic/drafts-context";
export const ROUTE_LOGIC_CHECK_DRAFTS = "/logic/check-drafts";
export const ROUTE_LOGIC_CHECK_KHMER_INPUT = "/logic/check-khmer-input";
export const ROUTE_LOGIC_KHMER_FANPAGE_INPUTS = "/logic/khmer-fanpage-inputs";
export const ROUTE_LOGIC_KHMER_RESULTS = "/logic/khmer-results";
/** Independent tasks per run: run number, start or queue, next queued, /status summary (TSK-1, amend 2026-12-02). */
export const ROUTE_LOGIC_TASK_NEXT_RUN = "/logic/task-next-run";
export const ROUTE_LOGIC_TASK_START = "/logic/task-start";
export const ROUTE_LOGIC_TASK_NEXT_QUEUED = "/logic/task-next-queued";
export const ROUTE_LOGIC_TASK_SUMMARY = "/logic/task-summary";
/** Rows the default flow writes for its run 01 tasks (TSK-1, Task 5). */
export const ROUTE_LOGIC_TASK_TRACK = "/logic/task-track";
/** KQT-11: image_generation, content_writing and khmer_translation ask whether their task was cancelled before each step. */
export const ROUTE_LOGIC_TASK_ALIVE = "/logic/task-alive";
/** "Huỷ hẳn" on a review: the task to close and, for run 01, the main flow to stop (TSK-2). */
export const ROUTE_LOGIC_APPROVAL_CANCEL = "/logic/approval-cancel";
/** What one pressed approval button means (TGL-6); host_bridge has already answered the callback. */
export const ROUTE_LOGIC_ROUTE_CALLBACK = "/logic/route-callback";
/** Folders of an image set and a post inside a SKU (TSK-1, IMG-3, TXT-3). */
export const ROUTE_LOGIC_VERSION_PATHS = "/logic/version-paths";
/** MNU: what one Telegram update means for the menu (command, menu messages or pass). */
export const ROUTE_LOGIC_MENU_ROUTE = "/logic/menu-route";

/** A SKU album has 6 images (IMG-1); the caller may pass another count. */
const DEFAULT_IMAGE_COUNT = 6;
const MAX_IMAGE_COUNT = 20;
const MAX_TEXT_LENGTH = 4000;
/** Numbers the operator confirmed for one text (image facts, TXT-2, amend 2026-12-11). */
const MAX_ALLOWED_NUMBER_ENTRIES = 100;
/**
 * `outbound_actions.external_id` of a video_upload is now `<video_id>:<upload_session_id>` (chunked upload, decision 0009 update
 * 2026-11-27). Rows of the old resumable upload hold Meta's handle (one ~207-character line per 1 MB of video; a 45 MB video gave
 * 9,359 characters): 200,000 characters keeps those readable so /logic/launch-plan can refuse them with a clear message.
 */
const MAX_EXTERNAL_ID_LENGTH = 200_000;

const feedbackBody = z.strictObject({
  text: z.string().max(MAX_TEXT_LENGTH),
  image_count: z.number().int().min(1).max(MAX_IMAGE_COUNT).default(DEFAULT_IMAGE_COUNT),
});
const editsBody = z.strictObject({ text: z.string().max(MAX_TEXT_LENGTH) });
const MAX_FANPAGE_KEYS = 50;
const productInfoBody = z.strictObject({ text: z.string().max(MAX_TEXT_LENGTH), fanpage_keys: z.array(z.string().max(64)).max(MAX_FANPAGE_KEYS).optional() });
const MAX_FILE_LIST = 500;
const MAX_NAME_LENGTH = 300;
const MAX_AI_PAYLOAD_KEYS = 100;
const MAX_SCENES = 1_000;
const FLOW_MODES = ["agent", "direct"] as const;
const fileList = z.array(z.string().max(MAX_NAME_LENGTH)).max(MAX_FILE_LIST);
const briefContext = { source_files: fileList.optional(), categories: z.array(z.string().max(64)).max(MAX_FANPAGE_KEYS).optional() };
const aiContext = {
  ...briefContext,
  candidate_scene_ids: z.array(z.string().max(120)).max(MAX_SCENES).optional(),
  expected_shots: z.array(z.number().int().min(1).max(MAX_IMAGE_COUNT)).max(MAX_IMAGE_COUNT).optional(),
  images_per_set: z.number().int().min(1).max(MAX_IMAGE_COUNT).optional(),
  flow_mode: z.enum(FLOW_MODES).optional(),
  scale_anchor: z.boolean().optional(),
  allowed_types: z.array(z.enum(POST_TYPES as [string, ...string[]])).max(POST_TYPES.length).optional(),
  has_promo: z.boolean().optional(),
  allowed_numbers: z.array(z.string().max(MAX_TEXT_LENGTH)).max(MAX_ALLOWED_NUMBER_ENTRIES).optional(),
  allowed_figures: z.array(z.string().max(MAX_TEXT_LENGTH)).max(MAX_ALLOWED_NUMBER_ENTRIES).optional(),
  source_vi: z
    .strictObject({
      post_vi: z.string().max(MAX_TEXT_LENGTH).optional(),
      intro_vi: z.string().max(MAX_TEXT_LENGTH).optional(),
      offer_vi: z.string().max(MAX_TEXT_LENGTH).optional(),
      promo_vi: z.string().max(MAX_TEXT_LENGTH).optional(),
    })
    .optional(),
};
const validateAiBody = z.strictObject({ schema: z.string().max(64), payload: z.unknown(), ...aiContext });
const mergeBriefBody = z.strictObject({
  product_info: z.record(z.string(), z.unknown()).optional(),
  ai_suggestion: z.record(z.string(), z.unknown()).refine((value) => Object.keys(value).length <= MAX_AI_PAYLOAD_KEYS, { message: "quá nhiều khóa" }),
  user_edits: z.record(z.string(), z.string().max(MAX_TEXT_LENGTH)).optional(),
  confirm_image_facts: z.boolean().optional(),
  ...briefContext,
});
const sceneRowSchema = z
  .object({
    scene_id: z.string().min(1).max(120),
    categories: z.union([z.string().max(500), z.array(z.string().max(64)).max(30)]),
    uses: z.number().min(0).optional(),
    wins: z.number().min(0).optional(),
    active: z.boolean().optional(),
    last_used_at: z.string().nullable().optional(),
  })
  .passthrough();
const pickScenesBody = z.strictObject({
  category: z.string().min(1).max(64),
  scenes: z.array(sceneRowSchema).max(MAX_SCENES),
  recent_scene_ids: z.array(z.string().max(120)).max(MAX_SCENES).optional(),
  n: z.number().int().min(1).max(50).optional(),
  explore_ratio: z.number().min(0).max(1).optional(),
  seed: z.union([z.string().max(200), z.number()]).optional(),
});

const planImageSetBody = z.strictObject({
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  category: z.string().min(1).max(64),
  scenes: z.array(sceneRowSchema).max(MAX_SCENES),
  used_scene_ids: z.array(z.string().max(120)).max(MAX_SCENES),
  used_by_set: z.array(z.strictObject({ set: z.number().int().min(1).max(99), scene_ids: z.array(z.string().max(120)).max(MAX_SCENES) })).max(99).optional(),
  current_set: z.number().int().min(1).max(99).optional(),
  idea: z.string().max(2000).nullable().optional(),
  n: z.number().int().min(1).max(50).optional(),
  explore_ratio: z.number().min(0).max(1).optional(),
  seed: z.union([z.string().max(200), z.number()]).optional(),
});

const MAX_COMMAND_LENGTH = 32;
const MAX_PATTERN_LENGTH = 200;
/** `settings.sku_pattern`: a regular expression source that must compile. */
const skuPatternSource = z
  .string()
  .min(1)
  .max(MAX_PATTERN_LENGTH)
  .refine((source) => {
    try {
      new RegExp(source);
      return true;
    } catch {
      return false;
    }
  }, { message: "sku_pattern không phải biểu thức chính quy hợp lệ" });
/** Rows of `tasks` read by n8n (TSK-1); extra columns such as `id` pass through. */
const MAX_TASK_ROWS = 2_000;
const MAX_TASK_FIELD_LENGTH = 64;
const MAX_TASK_ID_LENGTH = 120;
const MAX_TASK_INPUT_KEYS = 20;
const taskRow = z
  .object({
    task_id: z.string().max(MAX_TASK_ID_LENGTH).nullable().optional(),
    sku: z.string().max(MAX_SKU_LENGTH).nullable().optional(),
    type: z.string().max(MAX_TASK_FIELD_LENGTH).nullable().optional(),
    run_no: z.union([z.number(), z.string().max(MAX_TASK_FIELD_LENGTH)]).nullable().optional(),
    status: z.string().max(MAX_TASK_FIELD_LENGTH).nullable().optional(),
    step: z.string().max(MAX_TASK_FIELD_LENGTH).nullable().optional(),
    round: z.union([z.number(), z.string().max(MAX_TASK_FIELD_LENGTH)]).nullable().optional(),
    input: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
    last_error: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
    status_before_block: z.string().max(MAX_TASK_FIELD_LENGTH).nullable().optional(),
    created_at: z.string().max(MAX_TASK_FIELD_LENGTH).nullable().optional(),
    updated_at: z.string().max(MAX_TASK_FIELD_LENGTH).nullable().optional(),
  })
  .passthrough();
const taskRows = z.array(taskRow).max(MAX_TASK_ROWS);
/** `approvals` rows of one SKU (TSK-2): only the columns the keyboard needs are read, the rest pass through. */
const MAX_APPROVAL_ROWS = 500;
const keyboardApprovalRow = z
  .object({
    approval_id: z.string().max(MAX_TASK_FIELD_LENGTH).nullable().optional(),
    sku: z.string().max(MAX_SKU_LENGTH).nullable().optional(),
    stage: z.string().max(MAX_TASK_FIELD_LENGTH).nullable().optional(),
    state: z.string().max(MAX_TASK_FIELD_LENGTH).nullable().optional(),
    created_at: z.string().max(MAX_TASK_FIELD_LENGTH).nullable().optional(),
  })
  .passthrough();
const approvalRows = z.array(keyboardApprovalRow).max(MAX_APPROVAL_ROWS);
const routeCommandBody = z.strictObject({
  command: z.string().min(1).max(MAX_COMMAND_LENGTH),
  arg: z.string().max(MAX_TEXT_LENGTH),
  sku_pattern: skuPatternSource,
  sku_row: z.object({}).passthrough().nullable().optional(),
  task_rows: taskRows.nullable().optional(),
  approval_rows: approvalRows.nullable().optional(),
  slot_rows: z.array(z.object({}).passthrough()).max(MAX_TASK_ROWS).nullable().optional(),
  meta_dry_run: z.unknown().optional(),
  launch_lock: z.unknown().optional(),
  now: z.string().max(MAX_TEXT_LENGTH).optional(),
});

const imageSettingsBody = z.strictObject({
  images_per_set: z.unknown().optional(),
  max_image_rounds: z.unknown().optional(),
  quick_reply_images: z.unknown().optional(),
  start_round: z.unknown().optional(),
  scale_anchor: z.unknown().optional(),
});
const feedbackLine = z.strictObject({ image_no: z.number().int().min(1).max(MAX_IMAGE_COUNT), note: z.string().max(MAX_TEXT_LENGTH) });
const MAX_ROUNDS = 20;
const nextRoundBody = z.strictObject({
  round: z.number().int().min(1).max(MAX_ROUNDS + 1),
  max_image_rounds: z.number().int().min(1).max(MAX_ROUNDS),
  images_per_set: z.number().int().min(1).max(MAX_IMAGE_COUNT),
  full_redo: z.boolean().optional(),
  redo: z.array(z.number().int().min(1).max(MAX_IMAGE_COUNT)).max(MAX_IMAGE_COUNT).optional(),
  items: z.array(feedbackLine).max(MAX_FILE_LIST).optional(),
});
const roundImageSize = z.strictObject({
  index: z.number().int().min(1).max(MAX_IMAGE_COUNT),
  width: z.number().int().min(0),
  height: z.number().int().min(0),
  model: z.string().max(80).optional(),
  model_reason: z.string().max(40).optional(),
});
const roundImageWatermark = z.strictObject({ index: z.number().int().min(1).max(MAX_IMAGE_COUNT), outcome: z.string().max(40), reason: z.string().max(40).optional() });
const roundNoteBody = z.strictObject({
  round: z.number().int().min(1).max(MAX_ROUNDS + 1),
  max_image_rounds: z.number().int().min(1).max(MAX_ROUNDS),
  images: z.array(roundImageSize).max(MAX_IMAGE_COUNT).optional(),
  watermarks: z.array(roundImageWatermark).max(MAX_IMAGE_COUNT).optional(),
  main_model: z.string().max(80).optional(),
  preferred_model: z.string().max(80).optional(),
  size_sensitive: z.boolean().optional(),
});
const scoreBatchesBody = z.strictObject({
  reference_bytes: z.number().int().min(0).max(1_000_000_000),
  images: z.array(z.strictObject({ index: z.number().int().min(1).max(MAX_IMAGE_COUNT), bytes: z.number().int().min(0).max(1_000_000_000).nullable() })).max(MAX_IMAGE_COUNT),
});
const restoreRoundBody = z.strictObject({
  start_round: z.number().int().min(1).max(MAX_ROUNDS),
  images_per_set: z.number().int().min(1).max(MAX_IMAGE_COUNT),
  feedback: z.record(z.string(), z.unknown()).nullable(),
});

const MAX_ROWS = 2_000;
const rowObject = z.object({}).passthrough();
const roundContextBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  round: z.number().int().min(1).max(MAX_ROUNDS),
  keep: z.array(z.number().int().min(1).max(MAX_IMAGE_COUNT)).max(MAX_IMAGE_COUNT),
  recent_scene_window: z.number().int().min(0).max(MAX_ROWS),
  explore_ratio: z.number().min(0).max(1),
  sku_row: rowObject,
  brief: rowObject,
  skus: z.array(rowObject).max(MAX_ROWS),
  scenes: z.array(rowObject).max(MAX_ROWS),
  /** `settings.scale_anchor` as resolved by /logic/image-settings (ANC-8); missing means on. */
  scale_anchor: z.enum(["on", "off"]).optional(),
  /** Previous round's script of a partial redo and the shot numbers made again; give `redo_scene_hint` (IMG-5). */
  prev_script: z.unknown().optional(),
  redo_shots: z.array(z.number().int().min(1).max(MAX_IMAGE_COUNT)).max(MAX_IMAGE_COUNT).optional(),
  /** Returned untouched, so a workflow can carry a value across the call. */
  carry: z.record(z.string(), z.unknown()).optional(),
});
const anchorShotsBody = z.strictObject({
  shots: z.array(z.looseObject({ shotId: z.string().min(1).max(32), promptText: z.string().max(MAX_TEXT_LENGTH), referenceImages: z.array(z.string().min(1).max(MAX_NAME_LENGTH)).max(MAX_FILE_LIST) })).min(1).max(MAX_IMAGE_COUNT),
  scale_anchor_file: z.string().max(MAX_NAME_LENGTH).nullable(),
  /** Reference files that are the same source photo as the anchor (`/logic/round-context` → `anchor_duplicate_files`); dropped from the person shots (ANC-3). */
  anchor_duplicate_files: z.array(z.string().min(1).max(MAX_NAME_LENGTH)).max(MAX_FILE_LIST).optional(),
  /** Brief `name`: a watch or jewellery keeps its own wrist, so the bare-wrists sentence becomes "no other jewelry" (ANC-12). */
  product_name: z.string().max(MAX_NAME_LENGTH).optional(),
});
const matchRoundFilesBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  round: z.number().int().min(1).max(MAX_ROUNDS),
  images_per_set: z.number().int().min(1).max(MAX_IMAGE_COUNT),
  reference_files: z.array(z.string().max(MAX_NAME_LENGTH)).max(MAX_FILE_LIST),
  generated_by_shot: z.record(z.string(), z.string().nullable()),
  kept_files: z.array(z.string().max(MAX_NAME_LENGTH)).max(MAX_FILE_LIST),
});

const MAX_SOP_TEXT = 200_000;
const settingsRecord = z.record(z.string(), z.unknown());
const checkIntakeInputBody = z.strictObject({
  sku: z.unknown(),
  retry: z.unknown().optional(),
  settings: settingsRecord,
  sku_row_exists: z.boolean(),
  fanpages_json_text: z.string().max(MAX_SOP_TEXT),
  scenes_csv_text: z.string().max(MAX_SOP_TEXT),
});
const pickFlowModelBody = z.strictObject({ settings: settingsRecord, brief: rowObject });
const checkRoundInputBody = z.strictObject({
  sku: z.unknown(),
  round: z.unknown(),
  redo_images: z.unknown().optional(),
  feedback: z.unknown().optional(),
  feedback_text: z.unknown().optional(),
  settings: settingsRecord,
  sku_row_exists: z.boolean(),
});

/** Image set / post number (IMG-3, TXT-3): absent = 01 (`02_images/`, `03_content/`), NN >= 2 = `set_NN/`, `post_NN/`. */
const versionNo = z.number().int().min(FIRST_VERSION).max(MAX_VERSION).optional();
const versionPathsBody = z.strictObject({ set: versionNo, post: versionNo });
const MAX_POLLS_CEILING = 1_000;
const flowPollBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  round: z.number().int().min(1).max(MAX_ROUNDS),
  set: versionNo,
  job_id: z.string().max(200),
  shots_to_make: z.array(z.number().int().min(1).max(MAX_IMAGE_COUNT)).max(MAX_IMAGE_COUNT),
  poll_count: z.number().int().min(1).max(MAX_POLLS_CEILING),
  max_polls: z.number().int().min(1).max(MAX_POLLS_CEILING).optional(),
  job: z.object({}).passthrough(),
});

const MAX_AI_REPLY_BODY_BYTES = 5_000_000;
const parseAiReplyBody = z.strictObject({
  relay: z.object({ statusCode: z.number().nullable().optional(), body: z.unknown().optional(), error: z.object({}).passthrough().nullable().optional() }),
  sku: z.string().max(MAX_SKU_LENGTH),
  step: z.string().min(1).max(64),
  try_num: z.number().int().min(1).max(10),
  reject_empty: z.boolean().optional(),
});
const MAX_RETRY_ERRORS = 100;
const buildRetryPromptBody = z.strictObject({
  prompt_base: z.string().max(MAX_TEXT_LENGTH * 50),
  intro: z.string().max(MAX_TEXT_LENGTH),
  note: z.string().max(MAX_TEXT_LENGTH).optional(),
  previous_finish_reason: z.string().max(100).nullable().optional(),
  errors: z.array(z.object({ path: z.string().max(200).optional(), code: z.string().max(100), message_vi: z.string().max(MAX_TEXT_LENGTH) })).max(MAX_RETRY_ERRORS),
});

const MAX_FANPAGE_KEY_LENGTH = 64;
const MAX_OPENING_HISTORY = 5_000;
const MAX_OPENING_DAYS = 3_650;
const isoDateTime = z.string().max(64).refine((value) => !Number.isNaN(Date.parse(value)), { message: "không phải ngày giờ ISO" });
const videoFile = z.strictObject({ name: z.string().min(1).max(MAX_TEXT_LENGTH), path: z.string().min(1).max(MAX_TEXT_LENGTH), bytes: z.number().int().min(0) });
const MAX_VIDEO_FILES = 200;
const watchRow = z.object({ sku: z.string().max(MAX_SKU_LENGTH).nullable().optional(), status: z.string().max(MAX_TEXT_LENGTH).nullable().optional() });
const approvalRow = z.object({ sku: z.string().max(MAX_SKU_LENGTH).nullable().optional(), stage: z.string().max(MAX_TEXT_LENGTH).nullable().optional(), state: z.string().max(MAX_TEXT_LENGTH).nullable().optional() });
const videoTargetsBody = z.strictObject({
  source: z.enum(["schedule", "command"]),
  sku: z.string().max(MAX_SKU_LENGTH).nullable().optional(),
  rows: z.array(watchRow).max(MAX_ROWS),
  open_approvals: z.array(approvalRow).max(MAX_ROWS),
});
const videoButtonsBody = z.strictObject({ files: z.array(z.object({ name: z.string().min(1).max(MAX_TEXT_LENGTH) })).max(MAX_VIDEO_FILES) });
/** `schedule_slots.kind` as n8n returns it: `post`, `ads` or blank; any other text is refused by slotKindOf (message_vi). */
const MAX_SLOT_KIND_LENGTH = 16;
const slotKindText = z.string().max(MAX_SLOT_KIND_LENGTH).nullable().optional();
const slotRow = z.object({
  slot_at: z.string().max(100),
  sku: z.string().max(MAX_SKU_LENGTH),
  fanpage: z.string().max(MAX_TEXT_LENGTH),
  state: z.enum([SlotState.Reserved, SlotState.Used, SlotState.Released, SlotState.DryRun]),
  used_at: z.string().max(100).nullable().optional(),
  /** ADS-1: the post time of schedule-choice only looks at post slots. */
  kind: slotKindText,
});
const scheduleChoiceBody = z.strictObject({
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  name: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
  fanpages: z.array(z.string().min(1).max(MAX_TEXT_LENGTH)).min(1).max(MAX_ROWS),
  video_name: z.string().min(1).max(MAX_TEXT_LENGTH),
  price: z.unknown(),
  now: z.string().max(100),
  slots: z.array(slotRow).max(MAX_ROWS),
  settings: z.record(z.string(), z.unknown()).optional(),
});
const campScheduleBody = z.strictObject({ choice: z.string().min(1).max(MAX_TEXT_LENGTH) });
const adNamesBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  page_code: z.string().max(MAX_FANPAGE_KEY_LENGTH),
  now: z.string().max(MAX_TEXT_LENGTH),
  video_file: z.string().max(MAX_TEXT_LENGTH),
  sku_pattern: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
});
/** Settings values as n8n returns them (number or text); the rule reads and checks them. */
const budgetValue = z.union([z.number(), z.string().max(MAX_TEXT_LENGTH)]).nullable().optional();
const checkBudgetBody = z.strictObject({ budget_vnd: budgetValue, cap_vnd: budgetValue });
const adPlanText = z.string().max(MAX_TEXT_LENGTH).nullable().optional();
const adPlanBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  page: z.object({ page_code: adPlanText, facebook_page_id: adPlanText, ad_account_id: adPlanText }).passthrough(),
  /** The post id, or (Q2, Task 11) the video id whose post id is read on Meta later; never both. */
  post_id: adPlanText,
  video_id: adPlanText,
  video_file: z.string().max(MAX_TEXT_LENGTH),
  now: z.string().max(MAX_TEXT_LENGTH),
  brief: z.object({ age_min: budgetValue, age_max: budgetValue, gender: adPlanText, ad_age_min: budgetValue, ad_age_max: budgetValue, ad_gender: adPlanText }).passthrough().nullable().optional(),
  settings: z.record(z.string(), z.unknown()).nullable().optional(),
  template_id: adPlanText,
  sku_pattern: adPlanText,
  /** P6 Task 12: meta_ads's dry run; only a dry run accepts post_id DRY_RUN (a post that was only dry-run). */
  dry_run: z.boolean().nullable().optional(),
});
const pickVideoBody = z.strictObject({
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  video: z.array(videoFile).max(MAX_VIDEO_FILES),
  source: z.array(videoFile).max(MAX_VIDEO_FILES),
});
/** `schedule_slots.run_no` / `post` as n8n returns them (number, text or empty); host_bridge reads and checks them (slotRunOf). */
const MAX_SLOT_NUMBER_TEXT = 8;
const slotNumber = z.union([z.number(), z.string().max(MAX_SLOT_NUMBER_TEXT)]).nullable().optional();
/** `schedule_slots` rows as n8n returns them: other columns (id, createdAt, ...) pass through. */
const scheduleSlotRows = z
  .array(
    z
      .object({
        slot_at: isoDateTime,
        sku: z.string().max(MAX_SKU_LENGTH),
        fanpage: z.string().max(MAX_FANPAGE_KEY_LENGTH),
        state: z.enum([SlotState.Reserved, SlotState.Used, SlotState.Released, SlotState.DryRun]),
        used_at: isoDateTime.nullable().optional(),
        /** LCH-2: post run, post and video of the slot; blank = run 01, post 01, skus.video_file. */
        run_no: slotNumber,
        post: slotNumber,
        video_file: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
        /** ADS-1: `post` (blank) or `ads`; host_bridge refuses any other text with SCHEDULE_SLOT_KIND_INVALID (slotKindOf). */
        kind: slotKindText,
      })
      .passthrough(),
  )
  .max(MAX_ROWS);
const slotKind = z.enum([SlotKind.Post, SlotKind.Ads]);
const planSlotsBody = z.strictObject({
  mode: z.enum([ScheduleMode.NextDay, ScheduleMode.Now]),
  /** SCH-2, ADS-1: `post` (default, always now) or `ads` (camp: now or 0:05 tomorrow). */
  kind: slotKind.nullable().optional(),
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  fanpages: z.array(z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH)).min(1).max(MAX_FANPAGE_KEYS),
  now: isoDateTime,
  slots: scheduleSlotRows,
  settings: settingsRecord.optional(),
  /** LCH-2: the post run the slots belong to (absent = run 01, video_watch), its post and video. */
  run_no: versionNo.nullable(),
  post: versionNo.nullable(),
  video_file: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
});
const MAX_ACTION_LENGTH = 64;
const MAX_KEY_LENGTH = 200;
const MAX_TIME_LENGTH = 64;
const BOOLEAN_TEXT = { true: "true", false: "false" } as const;
/** `settings.meta_dry_run` may arrive as text; anything but a boolean or "true"/"false" is a bad body (no default). */
const dryRunFlag = z.union([z.boolean(), z.enum([BOOLEAN_TEXT.true, BOOLEAN_TEXT.false]).transform((value) => value === BOOLEAN_TEXT.true)]);
/** `dry_run` absent = true: `dry_run` slots stay done (the default of `meta_dry_run`). `kind` absent = both queues (ADS-1). */
const dueSlotsBody = z.strictObject({ now: isoDateTime, slots: scheduleSlotRows, settings: settingsRecord.optional(), dry_run: dryRunFlag.optional(), kind: slotKind.nullable().optional() });
/** `outbound_actions` rows as n8n returns them: other columns (id, payload_summary, ...) pass through. */
const outboundRow = z
  .object({
    idempotency_key: z.string().max(MAX_KEY_LENGTH).nullable().optional(),
    state: z.string().max(MAX_ACTION_LENGTH).nullable().optional(),
    external_id: z.string().max(MAX_EXTERNAL_ID_LENGTH).nullable().optional(),
    created_at: z.string().max(MAX_TIME_LENGTH).nullable().optional(),
    updated_at: z.string().max(MAX_TIME_LENGTH).nullable().optional(),
  })
  .passthrough();
const decideOutboundBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  fanpage: z.string().max(MAX_FANPAGE_KEY_LENGTH),
  action: z.string().max(MAX_ACTION_LENGTH),
  seq: z.number().nullable().optional(),
  /** Post run of `video_upload` / `post` (LCH-2); absent = 01. */
  run: z.number().nullable().optional(),
  sku_pattern: skuPatternSource.nullable().optional(),
  rows: z.array(outboundRow).max(MAX_ROWS),
  dry_run: dryRunFlag,
});
/** An ad account can hold thousands of camps; the caller sends every item of Meta's list (all pages). */
const MAX_FOUND_ITEMS = 20_000;
/** One item of Meta's list (`/campaigns`, `/adsets`, `/ads`, `/welcome_message_flows`); other fields pass through. */
const foundItem = z
  .object({
    id: z.string().min(1).max(MAX_ACTION_LENGTH),
    name: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
    effective_status: z.string().max(MAX_ACTION_LENGTH).nullable().optional(),
  })
  .passthrough();
const adStepBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  fanpage: z.string().max(MAX_FANPAGE_KEY_LENGTH),
  action: z.string().max(MAX_ACTION_LENGTH),
  /** Run NN of the `ads` task (adset, ad). */
  run: z.number().int().nullable().optional(),
  name: adPlanText,
  rows: z.array(outboundRow).max(MAX_ROWS),
  dry_run: dryRunFlag,
  found: z.array(foundItem).max(MAX_FOUND_ITEMS).nullable().optional(),
  sku_pattern: skuPatternSource.nullable().optional(),
});
/** A Meta answer as meta_ads relays it (`{ stage, relay }`, the meta_page_post shape): the body is read by the rule. */
const adMetaRelay = z
  .object({
    statusCode: z.number().int().nullable().optional(),
    body: z.record(z.string(), z.unknown()).nullable().optional(),
    error: z.object({ message: z.string().max(MAX_TEXT_LENGTH).nullable().optional() }).passthrough().nullable().optional(),
  })
  .passthrough();
const adMetaReplyBody = z.strictObject({
  op: z.enum([AdMetaOp.PostCheck, AdMetaOp.List, AdMetaOp.Create, AdMetaOp.PostId]),
  /** post_id: the page and the video whose post id is read (Q2, Task 11). */
  page_id: z.string().max(MAX_ACTION_LENGTH).nullable().optional(),
  video_id: z.string().max(MAX_ACTION_LENGTH).nullable().optional(),
  action: z.string().max(MAX_ACTION_LENGTH).nullable().optional(),
  attempt: z.number().int().nullable().optional(),
  page: z.number().int().min(0).nullable().optional(),
  found: z.array(foundItem).max(MAX_FOUND_ITEMS).nullable().optional(),
  stage: z.string().max(MAX_ACTION_LENGTH),
  relay: adMetaRelay.nullable(),
});
const adDryRunStep = z
  .object({
    action: z.string().max(MAX_ACTION_LENGTH),
    key: z.string().max(MAX_KEY_LENGTH),
    decision: z.string().max(MAX_ACTION_LENGTH),
    name: z.string().max(MAX_TEXT_LENGTH),
    external_id: z.string().max(MAX_EXTERNAL_ID_LENGTH).nullable().optional(),
  })
  .passthrough();
const MAX_AD_STEPS = 10;
const adDryRunBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  fanpage: z.string().max(MAX_FANPAGE_KEY_LENGTH),
  run: z.number().int(),
  now: z.string().max(MAX_TEXT_LENGTH),
  plan: z.record(z.string(), z.unknown()),
  steps: z.array(adDryRunStep).max(MAX_AD_STEPS),
  sku_pattern: skuPatternSource.nullable().optional(),
});
const adId = z.string().max(MAX_EXTERNAL_ID_LENGTH).nullable().optional();
const adsFinishBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  fanpage: z.string().max(MAX_FANPAGE_KEY_LENGTH),
  run: z.number().int(),
  dry_run: dryRunFlag,
  now: z.string().max(MAX_TEXT_LENGTH),
  names: z.object({ campaign: adPlanText, adset: adPlanText, ad: adPlanText, message_template: adPlanText }).passthrough(),
  budget_vnd: z.number(),
  /** The external id of each camp step (`message_template`, `campaign`, `adset`, `ad`). */
  ids: z.record(z.string().max(MAX_ACTION_LENGTH), adId),
  /** The `skus` row as n8n returns it: other columns pass through. */
  sku_row: z.object({ status: adPlanText, launched_at: adPlanText }).passthrough().nullable().optional(),
  dry_run_path: adPlanText,
  sku_pattern: skuPatternSource.nullable().optional(),
});
const MAX_POST_LENGTH = 20_000;
const MAX_JSON_TEXT_LENGTH = 200_000;
const MAX_EXECUTION_ID_LENGTH = 64;
const launchSkuRow = z
  .object({ sku: z.string().max(MAX_SKU_LENGTH).nullable().optional(), status: z.string().max(MAX_ACTION_LENGTH).nullable().optional(), video_file: z.string().max(MAX_TEXT_LENGTH).nullable().optional() })
  .passthrough();
const launchTargetBody = z.strictObject({
  now: isoDateTime,
  execution_id: z.string().min(1).max(MAX_EXECUTION_ID_LENGTH),
  settings: settingsRecord,
  slots: scheduleSlotRows,
  skus: z.array(launchSkuRow).max(MAX_ROWS),
  /** `tasks` rows: a run NN >= 02 slot runs only while its `post` task runs (absent: skus.status, as before LCH-2). */
  tasks: taskRows.nullable().optional(),
});
const listedVideo = z.object({ name: z.string().min(1).max(MAX_TEXT_LENGTH), path: z.string().min(1).max(MAX_TEXT_LENGTH), bytes: z.number().int().min(0) }).passthrough();
const launchInputsBody = z.strictObject({
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  fanpage: z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH),
  dry_run: dryRunFlag,
  fanpages_json_text: z.string().max(MAX_JSON_TEXT_LENGTH).nullable(),
  checks: z.unknown(),
  post: versionNo,
  videos: z.object({ video: z.array(listedVideo).max(MAX_VIDEO_FILES).optional(), source: z.array(listedVideo).max(MAX_VIDEO_FILES).optional() }).passthrough().nullable(),
  video_file: z.string().max(MAX_TEXT_LENGTH),
});
const launchSlotTarget = z
  .object({
    slot_at: isoDateTime,
    run_at: isoDateTime,
    late: z.boolean(),
    late_minutes: z.number().int().min(0),
    warning_vi: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
    sku_status: z.string().max(MAX_ACTION_LENGTH).nullable().optional(),
    /** launch-finish: the SKU's slots, to tell whether this post was the last one (TSK-1, Task 5). */
    slots: z
      .array(
        z
          .object({
            sku: z.string().max(MAX_SKU_LENGTH).nullable().optional(),
            fanpage: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
            slot_at: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
            state: z.string().max(MAX_ACTION_LENGTH).nullable().optional(),
            run_no: slotNumber,
          })
          .passthrough(),
      )
      .max(MAX_ROWS)
      .nullable()
      .optional(),
  })
  .passthrough();
const launchVideo = z.object({ name: z.string().min(1).max(MAX_TEXT_LENGTH), path: z.string().min(1).max(MAX_TEXT_LENGTH), bytes: z.number().int().min(0), file_type: z.string().max(MAX_ACTION_LENGTH) }).passthrough();
const launchPlanBody = z.strictObject({
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  fanpage: z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH),
  dry_run: dryRunFlag,
  now: isoDateTime,
  sku_pattern: skuPatternSource.nullable().optional(),
  rows: z.array(outboundRow).max(MAX_ROWS),
  post_km: z.string().max(MAX_POST_LENGTH),
  target: launchSlotTarget,
  inputs: z.object({ page_id: z.string().max(MAX_ACTION_LENGTH), page_name: z.string().max(MAX_TEXT_LENGTH).nullable().optional(), post_path: z.string().max(MAX_TEXT_LENGTH).nullable().optional(), video: launchVideo }).passthrough(),
  warnings_vi: z.array(z.string().max(MAX_TEXT_LENGTH)).max(MAX_ROWS).optional(),
  /** LCH-2: `target.run_no` / `target.post` of launch-target; absent = 01. */
  run_no: versionNo,
  post: versionNo,
});
const metaRelay = z.object({ statusCode: z.number().int().nullable().optional(), body: z.unknown().optional(), error: z.unknown().optional() }).passthrough();
const metaReplyBody = z.strictObject({
  step: z.enum(Object.values(MetaStep) as [MetaStep, ...MetaStep[]]),
  relay: metaRelay,
  reels_relay: metaRelay.nullable().optional(),
  videos_relay: metaRelay.nullable().optional(),
  page_id: z.string().max(MAX_ACTION_LENGTH).nullable().optional(),
  status_readable: z.boolean().optional(),
  now: isoDateTime,
  stage: z.enum(Object.values(SubStage) as [SubStage, ...SubStage[]]).optional(),
  file_size: z.number().int().min(0).optional(),
  range: z.strictObject({ start_offset: z.number().int().min(0), end_offset: z.number().int().min(0) }).optional(),
  attempt: z.number().int().min(1).optional(),
  calls: z.number().int().min(0).optional(),
  resume: z.boolean().optional(),
  resent: z.boolean().optional(),
  started_at: isoDateTime.nullable().optional(),
  purpose: z.enum([FeedPurpose.Lookup, FeedPurpose.Confirm]).optional(),
  message: z.string().max(MAX_POST_LENGTH).optional(),
  video_id: z.string().max(MAX_ACTION_LENGTH).nullable().optional(),
  since: isoDateTime.nullable().optional(),
  until: isoDateTime.nullable().optional(),
});
const launchFinishBody = z.strictObject({
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  fanpage: z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH),
  page_name: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
  dry_run: dryRunFlag,
  now: isoDateTime,
  target: launchSlotTarget,
  post_id: z.string().max(MAX_ACTION_LENGTH).nullable(),
  video_id: z.string().max(MAX_ACTION_LENGTH).nullable().optional(),
  posted_at: z.union([z.string().max(MAX_TIME_LENGTH), z.number()]).nullable().optional(),
  post_vi: z.string().max(MAX_POST_LENGTH).nullable().optional(),
  history: z.array(z.object({ post_id: z.string().max(MAX_ACTION_LENGTH).nullable().optional() }).passthrough()).max(MAX_ROWS),
  post_kind: z.enum(Object.values(PostKind) as [PostKind, ...PostKind[]]).nullable().optional(),
  dry_run_path: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
  warnings_vi: z.array(z.string().max(MAX_TEXT_LENGTH)).max(MAX_ROWS).optional(),
  run_no: versionNo,
  post: versionNo,
});
const campRun = z.number().int().min(FIRST_VERSION).max(MAX_VERSION);
const campAfterPostBody = z.strictObject({
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  fanpage: z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH),
  /** Post run of the slot just posted (absent = 01); only run 01 opens a camp. */
  run_no: campRun.nullable().optional(),
  dry_run: dryRunFlag,
  now: isoDateTime,
  /** `skus.schedule_mode`: `now` | `tomorrow`; anything else is read as "0:05 ngày mai" with a warning. */
  schedule_mode: z.string().max(MAX_ACTION_LENGTH).nullable().optional(),
  post_id: z.string().max(MAX_ACTION_LENGTH).nullable().optional(),
  video_file: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
  settings: settingsRecord.nullable().optional(),
  slots: scheduleSlotRows,
  tasks: taskRows,
  sku_pattern: skuPatternSource.nullable().optional(),
});
const campPostRefBody = z.strictObject({
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  fanpage: z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH),
  run_no: campRun,
  dry_run: dryRunFlag,
  tasks: taskRows,
  history: z
    .array(z.object({ sku: z.string().max(MAX_SKU_LENGTH).nullable().optional(), fanpage: z.string().max(MAX_FANPAGE_KEY_LENGTH).nullable().optional(), post_id: z.string().max(MAX_ACTION_LENGTH).nullable().optional() }).passthrough())
    .max(MAX_ROWS),
  sku_pattern: skuPatternSource.nullable().optional(),
});
/** One posted post offered by /ads (ADS-2): label, fanpage, ids and times are short texts. */
const MAX_ADS_LABEL_LENGTH = 200;
const adsPostRow = z.strictObject({
  choice: z.string().min(1).max(MAX_ACTION_LENGTH),
  fanpage: z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH),
  post_id: z.string().max(MAX_ACTION_LENGTH),
  video_file: z.string().min(1).max(MAX_ADS_LABEL_LENGTH),
  posted_at: z.string().max(MAX_ACTION_LENGTH),
  dry_run: z.boolean(),
  label: z.string().min(1).max(MAX_ADS_LABEL_LENGTH),
});
const adsChoicesBody = z.strictObject({
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  history: z
    .array(z.object({ sku: z.string().max(MAX_SKU_LENGTH).nullable().optional(), fanpage: z.string().max(MAX_FANPAGE_KEY_LENGTH).nullable().optional(), post_id: z.string().max(MAX_ACTION_LENGTH).nullable().optional(), posted_at: z.string().max(MAX_ACTION_LENGTH).nullable().optional() }).passthrough())
    .max(MAX_ROWS),
  slots: scheduleSlotRows,
  sku_video_file: z.string().max(MAX_ADS_LABEL_LENGTH).nullable().optional(),
  dry_run: dryRunFlag,
  sku_pattern: skuPatternSource.nullable().optional(),
});
const MAX_INTAKE_TEXT = 20_000;
const MAX_INTAKE_REPLY = 500;
const intakeAnswers = z.strictObject({
  fanpages: z.array(z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH)).max(MAX_FANPAGE_KEYS).optional(),
  sell_price_usd: z.number().positive().optional(),
  promo: z.string().max(MAX_INTAKE_REPLY).optional(),
  ad_age_min: z.number().int().nullable().optional(),
  ad_age_max: z.number().int().nullable().optional(),
  ad_gender: z.enum(["all", "male", "female"]).optional(),
});
const intakeFanpageKeys = z.array(z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH)).min(1).max(MAX_FANPAGE_KEYS);
const intakeInfoNextBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  info_text: z.string().max(MAX_INTAKE_TEXT).nullable(),
  fanpage_keys: intakeFanpageKeys,
  settings: settingsRecord,
  answers: intakeAnswers,
  edit: z.enum(Object.values(IntakeField) as [IntakeField, ...IntakeField[]]).nullable().optional(),
  sku_pattern: skuPatternSource.nullable().optional(),
});
const intakeInfoAnswerBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  field: z.string().max(MAX_ACTION_LENGTH),
  choice: z.string().max(MAX_ACTION_LENGTH).nullable().optional(),
  text: z.string().max(MAX_INTAKE_REPLY).nullable().optional(),
  fanpage_keys: intakeFanpageKeys,
  answers: intakeAnswers,
});
const intakeInfoFileBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  info_text: z.string().max(MAX_INTAKE_TEXT).nullable(),
  answers: intakeAnswers,
  fanpage_keys: intakeFanpageKeys,
  settings: settingsRecord,
  sku_pattern: skuPatternSource.nullable().optional(),
});
const adsStartBody = z.strictObject({
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  posts: z.array(adsPostRow).max(MAX_ROWS),
  choice: z.string().max(MAX_ACTION_LENGTH),
  camp_choice: z.string().max(MAX_ACTION_LENGTH),
  tasks: taskRows,
  /** P6 Task 14: every schedule_slots row (with `id`) and the settings, for the camp slot of the new task. */
  slots: scheduleSlotRows,
  settings: settingsRecord.nullable().optional(),
  now: isoDateTime,
  dry_run: dryRunFlag,
  sku_pattern: skuPatternSource.nullable().optional(),
});
const campFinishBody = z.strictObject({
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  fanpage: z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH),
  run_no: campRun,
  dry_run: dryRunFlag,
  target: z.object({ slot_at: isoDateTime, run_at: isoDateTime, late: z.boolean(), late_minutes: z.number().int().min(0) }).passthrough(),
});
const MAX_IMAGE_FILES = 200;
const pancakePlanBody = z.strictObject({
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  fanpage: z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH),
  run_no: campRun,
  images: z.array(z.string().max(MAX_TEXT_LENGTH)).max(MAX_IMAGE_FILES),
  quick_reply_images: z.coerce.number(),
  intro_km: z.string().max(MAX_TEXT_LENGTH),
  offer_km: z.string().max(MAX_TEXT_LENGTH),
  rows: z.array(outboundRow).max(MAX_ROWS),
  dry_run: dryRunFlag,
  sku_pattern: skuPatternSource.nullable().optional(),
});
const MAX_QUICK_REPLIES = 5_000;
const pancakeAnswer = z.object({ statusCode: z.number().nullable().optional(), body: z.unknown() });
const pancakeTemplate = z.record(z.string(), z.unknown());
const pancakeAsset = z.strictObject({
  id: z.string().max(MAX_TEXT_LENGTH),
  content_id: z.string().max(MAX_TEXT_LENGTH),
  fb_id: z.string().max(MAX_TEXT_LENGTH).nullable(),
  url: z.string().max(MAX_TEXT_LENGTH),
  preview_url: z.string().max(MAX_TEXT_LENGTH),
  image_data: z.record(z.string(), z.unknown()),
  mime_type: z.string().max(MAX_FANPAGE_KEY_LENGTH),
  name: z.string().max(MAX_TEXT_LENGTH),
});
const pancakeReplyBody = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal(PancakeOp.Find), shortcut: z.string().min(1).max(MAX_SKU_LENGTH), response: pancakeAnswer }),
  z.strictObject({ op: z.literal(PancakeOp.Upload), file: z.string().min(1).max(MAX_TEXT_LENGTH), response: pancakeAnswer }),
  z.strictObject({
    op: z.literal(PancakeOp.Build),
    shortcut: z.string().min(1).max(MAX_SKU_LENGTH),
    intro_km: z.string().max(MAX_TEXT_LENGTH),
    offer_km: z.string().max(MAX_TEXT_LENGTH),
    assets: z.array(pancakeAsset).max(MAX_IMAGE_FILES),
    quick_replies: z.array(pancakeTemplate).max(MAX_QUICK_REPLIES),
    current_settings_key: z.string().min(1).max(MAX_TEXT_LENGTH),
    type_id: z.string().max(MAX_FANPAGE_KEY_LENGTH).nullish(),
    new_id: z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH),
  }),
  z.strictObject({ op: z.literal(PancakeOp.Save), response: pancakeAnswer }),
]);
const checkPostBody = z.strictObject({
  text_vi: z.string().max(MAX_TEXT_LENGTH),
  promo: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
  allowed_numbers: z.array(z.string().max(MAX_TEXT_LENGTH)).max(MAX_ROWS).optional(),
  allowed_figures: z.array(z.string().max(MAX_TEXT_LENGTH)).max(MAX_ALLOWED_NUMBER_ENTRIES).optional(),
  layout: z.enum([PostLayout.Free, PostLayout.PageFormula]).optional(),
});
const checkUserPostBody = z.strictObject({
  text: z.string().max(MAX_TEXT_LENGTH),
  sku: z.string().min(1).max(64),
  promo: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
  allowed_numbers: z.array(z.string().max(MAX_TEXT_LENGTH)).max(MAX_ROWS).optional(),
  allowed_figures: z.array(z.string().max(MAX_TEXT_LENGTH)).max(MAX_ALLOWED_NUMBER_ENTRIES).optional(),
  layout: z.enum([PostLayout.Free, PostLayout.PageFormula]).optional(),
  shop_names: z.array(z.string().max(MAX_TEXT_LENGTH)).max(MAX_ROWS).optional(),
  fanpages: z.array(z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH)).max(MAX_ROWS),
  history: z
    .array(z.object({ fanpage: z.string().max(MAX_FANPAGE_KEY_LENGTH), opening_line: z.string().max(MAX_TEXT_LENGTH), posted_at: z.string().max(64) }).passthrough())
    .max(MAX_OPENING_HISTORY),
  now: isoDateTime.optional(),
  days: z.number().int().min(1).max(MAX_OPENING_DAYS).optional(),
});
const checkOpeningBody = z.strictObject({
  opening_line: z.string().max(MAX_TEXT_LENGTH),
  fanpage: z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH),
  history: z
    .array(z.object({ fanpage: z.string().max(MAX_FANPAGE_KEY_LENGTH), opening_line: z.string().max(MAX_TEXT_LENGTH), posted_at: z.string().max(64) }).passthrough())
    .max(MAX_OPENING_HISTORY),
  now: isoDateTime.optional(),
  days: z.number().int().min(1).max(MAX_OPENING_DAYS).default(OPENING_HISTORY_DAYS),
});
const pickPostTypesBody = z.strictObject({
  promo: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
  restock: z.union([z.boolean(), z.string().max(16)]).nullable().optional(),
  seed: z.union([z.string().max(200), z.number()]).optional(),
});

const MAX_TEMPLATE_TEXTS = 20;
const MAX_TEXT_KEY_LENGTH = 64;
const MAX_PRICE_TEXT_LENGTH = 32;
const templateTexts = z
  .record(z.string().max(MAX_TEXT_KEY_LENGTH), z.string().max(MAX_TEXT_LENGTH))
  .refine((value) => Object.keys(value).length <= MAX_TEMPLATE_TEXTS, { message: "quá nhiều tin" });
const priceValue = z.union([z.number(), z.string().max(MAX_PRICE_TEXT_LENGTH)]);
const fillTemplatesBody = z.strictObject({
  texts: templateTexts,
  values: z.strictObject({
    PRICE: priceValue,
    PROMO: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
  }),
});
const checkKhmerBody = z.strictObject({
  texts: templateTexts,
  sku: z.string().max(MAX_SKU_LENGTH).nullable().optional(),
  price: priceValue,
  allowed_numbers: z.array(z.string().max(MAX_TEXT_LENGTH)).max(MAX_ALLOWED_NUMBER_ENTRIES),
  allowed_figures: z.array(z.string().max(MAX_TEXT_LENGTH)).max(MAX_ALLOWED_NUMBER_ENTRIES).optional(),
  post_vi: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
});
const appendSkuBody = z.strictObject({
  text: z.string().max(MAX_TEXT_LENGTH),
  sku: z.string().max(MAX_SKU_LENGTH),
  sku_pattern: skuPatternSource.optional(),
});

const MAX_CONTENT_ROUNDS = 20;
/** `post_history` rows as n8n returns them: a date column may be null, other columns pass through. */
const postHistoryRows = z
  .array(
    z
      .object({
        fanpage: z.string().max(MAX_FANPAGE_KEY_LENGTH).nullable().optional(),
        opening_line: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
        posted_at: z.string().max(64).nullable().optional(),
      })
      .passthrough(),
  )
  .max(MAX_OPENING_HISTORY);
const contentFanpages = z.array(z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH)).min(1).max(MAX_FANPAGE_KEYS);
const postTypeList = z.array(z.enum(POST_TYPES as [string, ...string[]])).min(1).max(POST_TYPES.length);
const openingDays = z.number().int().min(1).max(MAX_OPENING_DAYS).default(OPENING_HISTORY_DAYS);
/** The reviewer's idea of a new post or set as stored in the task (checked when the task was opened). */
const MAX_IDEA_TEXT = 2000;
const ideaText = z.string().max(MAX_IDEA_TEXT).nullable().optional();
const checkContentInputBody = z.strictObject({
  sku: z.unknown(),
  start_round: z.unknown().optional(),
  settings: settingsRecord,
  sku_row: rowObject.nullable(),
  brief: rowObject.nullable(),
  fanpages_json_text: z.string().max(MAX_SOP_TEXT),
  post: versionNo,
  idea: ideaText,
  task_rows: taskRows.nullable().optional(),
});
const nextContentRoundBody = z.strictObject({
  round: z.number().int().min(1).max(MAX_CONTENT_ROUNDS + 1),
  max_content_rounds: z.number().int().min(1).max(MAX_CONTENT_ROUNDS),
});
const draftsContextBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  types: postTypeList,
  brief: rowObject,
  promo: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
  fanpages: contentFanpages,
  history: postHistoryRows,
  days: openingDays,
  now: isoDateTime.optional(),
  feedback: z.array(rowObject).max(MAX_ROWS),
  post: versionNo,
  idea: ideaText,
});
const checkDraftsBody = z.strictObject({
  drafts: z.unknown(),
  rewritten: z.unknown().optional(),
  allowed_types: postTypeList,
  promo: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
  brief: rowObject.nullable().optional(),
  fanpages: contentFanpages,
  history: postHistoryRows,
  days: openingDays,
  now: isoDateTime.optional(),
});

const checkKhmerInputBody = z.strictObject({
  sku: z.unknown(),
  settings: settingsRecord,
  sku_row: rowObject.nullable(),
  brief: rowObject.nullable(),
  fanpages_json_text: z.string().max(MAX_SOP_TEXT),
  post: versionNo,
  task_rows: taskRows.nullable().optional(),
});
const khmerFanpages = z.array(z.strictObject({ fanpage: z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH) })).min(1).max(MAX_FANPAGE_KEYS);
const khmerFanpageInputsBody = z.strictObject({
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  sku_pattern: skuPatternSource.optional(),
  translation: z.strictObject({
    post_km: z.string().max(MAX_TEXT_LENGTH),
    intro_km: z.string().max(MAX_TEXT_LENGTH),
    offer_km: z.string().max(MAX_TEXT_LENGTH),
    promo_km: z.string().max(MAX_TEXT_LENGTH),
  }),
  fanpages: khmerFanpages,
  price: priceValue,
  promo_vi: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
  post_vi: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
  user_numbers: z.array(z.string().max(MAX_TEXT_LENGTH)).max(MAX_ALLOWED_NUMBER_ENTRIES).nullable().optional(),
  user_figures: z.array(z.string().max(MAX_TEXT_LENGTH)).max(MAX_ALLOWED_NUMBER_ENTRIES).nullable().optional(),
  has_promo: z.boolean(),
});
const stepIssue = z.object({ code: z.string().max(100), text: z.string().max(MAX_TEXT_KEY_LENGTH).optional(), message_vi: z.string().max(MAX_TEXT_LENGTH).optional(), action_vi: z.string().max(MAX_TEXT_LENGTH).optional() }).passthrough();
const stepIssues = z.array(stepIssue).max(MAX_RETRY_ERRORS).optional();
const khmerResultsBody = z.strictObject({
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  post: versionNo,
  now: isoDateTime,
  price: priceValue,
  post_source: z.enum(["ai", "user"]).optional(),
  user_warnings: z.array(z.string().max(MAX_TEXT_LENGTH)).max(MAX_ROWS).optional(),
  expected_fanpages: z.array(z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH)).max(MAX_FANPAGE_KEYS),
  results: z
    .array(
      z.object({
        fanpage: z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH),
        fill: z.object({ ok: z.boolean(), filled: templateTexts.optional(), errors: stepIssues }).passthrough(),
        append: z.object({ ok: z.boolean(), text: z.string().max(MAX_TEXT_LENGTH).optional(), errors: stepIssues }).passthrough(),
        check: z.object({ ok: z.boolean(), errors: stepIssues }).passthrough(),
      }),
    )
    .max(MAX_FANPAGE_KEYS),
});

const taskLane = {
  sku: z.string().max(MAX_SKU_LENGTH),
  type: z.string().max(MAX_TASK_FIELD_LENGTH),
  rows: taskRows,
  sku_pattern: skuPatternSource.nullable().optional(),
};
const taskNextRunBody = z.strictObject({ ...taskLane, has_legacy: z.boolean().optional() });
/** `tasks.input`: flat JSON of what the task works on (set, post, video, fanpage, idea…). */
const taskInput = z
  .record(z.string().max(MAX_TASK_FIELD_LENGTH), z.union([z.string().max(MAX_TEXT_LENGTH), z.number(), z.boolean(), z.null()]))
  .refine((value) => Object.keys(value).length <= MAX_TASK_INPUT_KEYS, { message: "quá nhiều khóa" });
const taskStartBody = z.strictObject({ ...taskLane, has_legacy: z.boolean().optional(), input: taskInput.nullable().optional(), now: isoDateTime });
const taskNextQueuedBody = z.strictObject({ ...taskLane, now: isoDateTime });
const MAX_TASK_CHANGES = 10;
const taskChange = z.strictObject({
  type: z.string().max(MAX_TASK_FIELD_LENGTH),
  status: z.string().max(MAX_TASK_FIELD_LENGTH),
  step: z.string().max(MAX_TASK_FIELD_LENGTH),
  run_no: z.number().int().nullable().optional(),
  round: z.number().int().min(0).nullable().optional(),
  last_error: z.string().max(MAX_TEXT_LENGTH).nullable().optional(),
  input: taskInput.nullable().optional(),
});
const taskTrackBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  rows: taskRows,
  now: isoDateTime,
  sku_pattern: skuPatternSource.nullable().optional(),
  sku_row: z.object({}).passthrough().nullable().optional(),
  changes: z.array(taskChange).max(MAX_TASK_CHANGES).nullable().optional(),
});
const taskAliveBody = z.strictObject({
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  type: z.enum(TASK_TYPES as [string, ...string[]]),
  run_no: z.number().int().min(RUN_MIN).max(RUN_MAX).nullable().optional(),
  rows: taskRows,
});
/** Raw `scenes` rows from n8n (counters may be empty); host_bridge normalises them. */
const rawSceneRow = z.object({ scene_id: z.string().min(1).max(120) }).passthrough();
const MAX_IMAGE_COUNT_SOURCE = 10_000;
const imageSetStartBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  idea: z.string().max(2000).nullable().optional(),
  sku_row: z.object({}).passthrough().nullable(),
  source_images: z.number().int().min(0).max(MAX_IMAGE_COUNT_SOURCE),
  used_scene_ids: z.array(z.string().max(120)).max(MAX_SCENES),
  scenes: z.array(rawSceneRow).max(MAX_SCENES),
  task_rows: taskRows,
  now: isoDateTime,
  sku_pattern: skuPatternSource.nullable().optional(),
  explore_ratio: z.number().min(0).max(1).optional(),
  seed: z.union([z.string().max(200), z.number()]).optional(),
});
const postStartBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  idea: ideaText,
  sku_row: z.object({}).passthrough().nullable(),
  has_brief: z.boolean(),
  task_rows: taskRows,
  now: isoDateTime,
  sku_pattern: skuPatternSource.nullable().optional(),
});
const fanpageKeys = z.array(z.string().min(1).max(MAX_FANPAGE_KEY_LENGTH)).max(MAX_FANPAGE_KEYS);
const listedVideos = z.object({ video: z.array(listedVideo).max(MAX_VIDEO_FILES).optional(), source: z.array(listedVideo).max(MAX_VIDEO_FILES).optional() }).passthrough().nullable();
const postRunStartBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  fanpage: z.string().max(MAX_FANPAGE_KEY_LENGTH).nullable().optional(),
  sku_row: z.object({}).passthrough().nullable(),
  task_rows: taskRows,
  fanpages_json_text: z.string().max(MAX_JSON_TEXT_LENGTH).nullable(),
  now: isoDateTime,
  sku_pattern: skuPatternSource.nullable().optional(),
  /** Task 10: `/retry SKU post NN` at the choice asks run NN again (the rule checks the range and the run's row). */
  post_run: z.number().int().nullable().optional(),
});
const MAX_POST_CHOICES = MAX_VERSION;
const postRunChoicesBody = z.strictObject({
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  fanpages: fanpageKeys.min(1),
  posts: z.array(z.strictObject({ post: z.number().int().min(FIRST_VERSION).max(MAX_VERSION), checks: z.unknown(), post_vi: z.string().max(MAX_POST_LENGTH).nullable().optional() })).max(MAX_POST_CHOICES),
  videos: listedVideos,
});
const postRunCheckBody = z.strictObject({
  sku: z.string().max(MAX_SKU_LENGTH),
  post_run: z.number().int(),
  post: z.number().int(),
  video_file: z.string().max(MAX_TEXT_LENGTH),
  fanpages: fanpageKeys,
  mode: z.string().max(MAX_ACTION_LENGTH).nullable().optional(),
  checks: z.unknown(),
  post_vi: z.string().max(MAX_POST_LENGTH).nullable().optional(),
  videos: listedVideos,
  dry_run: dryRunFlag,
  history: postHistoryRows,
  now: isoDateTime,
  days: z.number().int().min(1).max(MAX_OPENING_DAYS).optional(),
  task_rows: taskRows,
  sku_pattern: skuPatternSource.nullable().optional(),
});
const approvalCancelBody = z.strictObject({
  sku: z.string().min(1).max(MAX_SKU_LENGTH),
  stage: z.string().max(MAX_TASK_FIELD_LENGTH),
  sku_row: z.object({}).passthrough().nullable().optional(),
  sku_pattern: skuPatternSource.nullable().optional(),
});
const MAX_CALLBACK_TEXT = 16384;
const routeCallbackBody = z.strictObject({
  update_id: z.number().int().min(0),
  query: z.strictObject({
    id: z.string().min(1).max(MAX_TASK_FIELD_LENGTH * 4),
    data: z.string().max(MAX_TASK_FIELD_LENGTH * 4).optional(),
    message: z
      .object({ message_id: z.number().int().optional(), text: z.string().max(MAX_CALLBACK_TEXT).optional(), reply_markup: z.object({}).passthrough().optional() })
      .passthrough()
      .optional(),
  }),
  approvals: z.array(z.object({}).passthrough()).max(MAX_TASK_ROWS),
  skus: z.array(z.object({}).passthrough()).max(MAX_TASK_ROWS),
  chat_id: z.string().min(1).max(MAX_TASK_FIELD_LENGTH),
  sku_pattern: skuPatternSource,
});
const taskSummaryBody = z.strictObject({ sku: z.string().min(1).max(MAX_SKU_LENGTH), rows: taskRows, sku_row: z.object({}).passthrough().nullable().optional() });

const menuRows = z.array(z.object({}).passthrough()).max(MAX_TASK_ROWS);
const menuRouteBody = z.strictObject({
  update: z.object({}).passthrough(),
  tasks: menuRows,
  approvals: menuRows,
  skus: menuRows,
  settings: z.object({}).passthrough(),
  sku_pattern: skuPatternSchema,
});

function bodyShapeError(error: z.ZodError): ApiError {
  const detail = error.issues.map((issue) => `${issue.path.join(".") || "thân"}: ${issue.message}`).join("; ");
  return new ApiError(
    HttpStatus.BadRequest,
    ErrorCode.BodyInvalid,
    `Thân yêu cầu sai dạng (${detail}).`,
    "Gửi {\"text\": \"...\"} (và image_count cho parse-feedback) theo docs/contracts/host_bridge_api.md.",
  );
}

export async function handleLogicRoute(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { method: string; path: string },
  deps: { dataRoot: string },
): Promise<boolean> {
  if (ctx.method !== "POST") {
    return false;
  }
  if (ctx.path === ROUTE_LOGIC_MENU_ROUTE) {
    const body = menuRouteBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    const { sku_pattern, ...input } = body.data;
    sendJson(res, HttpStatus.Ok, await menuRoute(input, () => listInboxSkus(deps.dataRoot, sku_pattern)));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_PARSE_FEEDBACK) {
    const body = feedbackBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, parseFeedback(body.data.text, body.data.image_count));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_PARSE_EDITS) {
    const body = editsBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, parseEdits(body.data.text));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_PARSE_PRODUCT_INFO) {
    const body = productInfoBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, parseProductInfo(body.data.text, { fanpageKeys: body.data.fanpage_keys }));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_VALIDATE_AI) {
    const body = validateAiBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    const { schema, payload, ...context } = body.data;
    sendJson(res, HttpStatus.Ok, validateAi(schema, payload, context));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_MERGE_BRIEF) {
    const body = mergeBriefBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, mergeBrief(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_PLAN_IMAGE_SET) {
    const body = planImageSetBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    const plan = planImageSet(body.data);
    sendJson(res, HttpStatus.Ok, plan.ok ? { ...plan, hint: ideaHint(plan.idea) } : plan);
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_IMAGE_SET_START) {
    const body = imageSetStartBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, startImageSet(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_POST_START) {
    const body = postStartBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, startPost(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_POST_RUN_START) {
    const body = postRunStartBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, startPostRun(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_POST_RUN_CHOICES) {
    const body = postRunChoicesBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, postRunChoices(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_POST_RUN_CHECK) {
    const body = postRunCheckBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, checkPostRun(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_PICK_SCENES) {
    const body = pickScenesBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, pickScenes(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_ROUTE_COMMAND) {
    const body = routeCommandBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, { item: routeCommand({ ...body.data, now: body.data.now ?? new Date().toISOString() }) });
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_IMAGE_SETTINGS) {
    const body = imageSettingsBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, resolveImageSettings(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_NEXT_ROUND) {
    const body = nextRoundBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, nextRound(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_ROUND_NOTE) {
    const body = roundNoteBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, roundNote(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_SCORE_BATCHES) {
    const body = scoreBatchesBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, planScoringBatches(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_RESTORE_ROUND) {
    const body = restoreRoundBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, restoreRound(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_ROUND_CONTEXT) {
    const body = roundContextBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    const { carry, ...input } = body.data;
    sendJson(res, HttpStatus.Ok, { ...buildRoundContext(input), carry: carry ?? {} });
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_ANCHOR_SHOTS) {
    const body = anchorShotsBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    const anchored = anchorShots(body.data.shots, body.data.scale_anchor_file, body.data.anchor_duplicate_files ?? []);
    sendJson(res, HttpStatus.Ok, anchored.ok ? clearWrists(anchored.shots, body.data.product_name ?? "") : anchored);
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_PICK_FLOW_MODEL) {
    const body = pickFlowModelBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, pickFlowModels(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_MATCH_ROUND_FILES) {
    const body = matchRoundFilesBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, matchRoundFiles(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_CHECK_INTAKE_INPUT) {
    const body = checkIntakeInputBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, checkIntakeInput(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_CHECK_ROUND_INPUT) {
    const body = checkRoundInputBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, checkRoundInput(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_VERSION_PATHS) {
    const body = versionPathsBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, versionPaths(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_FLOW_POLL_DECISION) {
    const body = flowPollBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, decideFlowPoll(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_PARSE_AI_REPLY) {
    const body = parseAiReplyBody.safeParse(await readJsonObject(req, { limitBytes: MAX_AI_REPLY_BODY_BYTES }));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, parseAiReply(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_BUILD_RETRY_PROMPT) {
    const body = buildRetryPromptBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, { prompt: buildRetryPrompt(body.data) });
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_VIDEO_TARGETS) {
    const body = videoTargetsBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, videoWatchTargets(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_VIDEO_BUTTONS) {
    const body = videoButtonsBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, { buttons: videoChoiceButtons(body.data.files) });
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_SCHEDULE_CHOICE) {
    const body = scheduleChoiceBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, scheduleChoice(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_CAMP_SCHEDULE) {
    const body = campScheduleBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, campScheduleOfChoice(body.data.choice));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_AD_NAMES) {
    const body = adNamesBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, adNames(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_CHECK_BUDGET) {
    const body = checkBudgetBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, checkBudget(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_AD_PLAN) {
    const body = adPlanBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, adPlan(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_AD_STEP) {
    const body = adStepBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, decideAdStep(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_AD_META_REPLY) {
    const body = adMetaReplyBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, adMetaReply(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_AD_DRY_RUN) {
    const body = adDryRunBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    // The plan is /logic/ad-plan's own answer passed back; adDryRunFile checks the fields it reads.
    sendJson(res, HttpStatus.Ok, adDryRunFile({ ...body.data, plan: body.data.plan as unknown as AdPlan }));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_ADS_FINISH) {
    const body = adsFinishBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, adsFinish(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_PICK_VIDEO) {
    const body = pickVideoBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, pickVideo(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_PLAN_SLOTS) {
    const body = planSlotsBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, planSlots(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_DUE_SLOTS) {
    const body = dueSlotsBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, dueSlots(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_DECIDE_OUTBOUND) {
    const body = decideOutboundBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, decideOutbound(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_LAUNCH_TARGET) {
    const body = launchTargetBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, launchTarget(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_LAUNCH_INPUTS) {
    const body = launchInputsBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, launchInputs(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_LAUNCH_PLAN) {
    const body = launchPlanBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, planLaunch(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_META_REPLY) {
    const body = metaReplyBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, metaReply(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_LAUNCH_FINISH) {
    const body = launchFinishBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, launchFinish(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_CAMP_AFTER_POST) {
    const body = campAfterPostBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, campAfterPost(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_CAMP_POST_REF) {
    const body = campPostRefBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, campPostRef(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_ADS_CHOICES) {
    const body = adsChoicesBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, adsChoices(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_INTAKE_INFO_NEXT) {
    const body = intakeInfoNextBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, intakeInfoNext(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_INTAKE_INFO_ANSWER) {
    const body = intakeInfoAnswerBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, intakeInfoAnswer(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_INTAKE_INFO_FILE) {
    const body = intakeInfoFileBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, intakeInfoFile(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_ADS_START) {
    const body = adsStartBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, adsStart(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_CAMP_FINISH) {
    const body = campFinishBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, campFinish(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_PANCAKE_PLAN) {
    const body = pancakePlanBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, pancakePlan(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_PANCAKE_REPLY) {
    const body = pancakeReplyBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, pancakeReply(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_CHECK_POST) {
    const body = checkPostBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, checkPost(body.data.text_vi, { promo: body.data.promo, allowed_numbers: body.data.allowed_numbers, allowed_figures: body.data.allowed_figures, layout: body.data.layout }));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_CHECK_USER_POST) {
    const body = checkUserPostBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, checkUserPost(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_CHECK_OPENING) {
    const body = checkOpeningBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    const { opening_line, history, ...options } = body.data;
    sendJson(res, HttpStatus.Ok, checkOpening(opening_line, history, options));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_PICK_POST_TYPES) {
    const body = pickPostTypesBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, pickPostTypes(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_FILL_TEMPLATES) {
    const body = fillTemplatesBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, fillTemplates(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_CHECK_KHMER) {
    const body = checkKhmerBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, checkKhmer(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_CHECK_CONTENT_INPUT) {
    const body = checkContentInputBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, checkContentInput(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_NEXT_CONTENT_ROUND) {
    const body = nextContentRoundBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, nextContentRound(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_DRAFTS_CONTEXT) {
    const body = draftsContextBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, buildDraftsContext(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_CHECK_DRAFTS) {
    const body = checkDraftsBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, checkDrafts(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_CHECK_KHMER_INPUT) {
    const body = checkKhmerInputBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, checkKhmerInput(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_KHMER_FANPAGE_INPUTS) {
    const body = khmerFanpageInputsBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, khmerFanpageInputs(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_KHMER_RESULTS) {
    const body = khmerResultsBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, buildKhmerResults(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_TASK_NEXT_RUN) {
    const body = taskNextRunBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, nextRunNo(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_TASK_START) {
    const body = taskStartBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, startTask(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_TASK_NEXT_QUEUED) {
    const body = taskNextQueuedBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, nextQueuedTask(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_TASK_TRACK) {
    const body = taskTrackBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, trackTasks(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_TASK_ALIVE) {
    const body = taskAliveBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, taskAlive(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_APPROVAL_CANCEL) {
    const body = approvalCancelBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, planApprovalCancel(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_ROUTE_CALLBACK) {
    const body = routeCallbackBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, { item: routeCallback(body.data as Parameters<typeof routeCallback>[0]) });
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_TASK_SUMMARY) {
    const body = taskSummaryBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, summarizeTasks(body.data));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_APPEND_SKU) {
    const body = appendSkuBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, appendSku(body.data.text, body.data.sku, { skuPattern: body.data.sku_pattern }));
    return true;
  }
  return false;
}