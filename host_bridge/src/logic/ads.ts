/**
 * Ad names and the daily budget cap (ADS-1, AD-1; P6 Task 7). Pure; `now` is always passed in.
 * Camp `SKU | PAGE | Mess`; ad set and ad `SKU | PAGE | DDMMYY | <video file stem>`; message template = SKU (sop/message_template.md).
 * The budget is whole VND: VND has no minor unit in the Marketing API, so no factor and no minimum (P6 Task 4).
 */
import type { LogicIssue } from "./issue.js";
import {
  DRY_RUN_EXTERNAL_ID,
  OutboundAction,
  OutboundDecision,
  OutboundState,
  type OutboundDecisionResult,
  type OutboundRecord,
  type OutboundRow,
  decideOutbound,
  outboundKey,
} from "./outbound.js";
import { checkSku } from "./tasks.js";

export const NAME_SEPARATOR = " | ";
export const CAMPAIGN_SUFFIX = "Mess";
/** Phnom Penh is UTC+7 all year (as in schedule.ts). */
const OFFSET_MS = 7 * 60 * 60_000;
const YEAR_DIGITS = 2;
const PAD = 2;
/** `|` splits the name parts; a part containing it would make the name unreadable by name lookup. */
const NAME_PART_FORBIDDEN = "|";
const WHOLE_NUMBER = /^\d+$/;
const THOUSANDS = /\B(?=(\d{3})+(?!\d))/g;

type Failure = { ok: false; error: LogicIssue };
const fail = (code: string, message_vi: string, action_vi: string): Failure => ({ ok: false, error: { code, message_vi, action_vi } });
const text = (value: unknown): string => (value === null || value === undefined ? "" : String(value).trim());
/** Whole VND with dot thousands, e.g. `222.222 ₫` (notices and messages). */
export const formatVnd = (value: number): string => `${String(value).replace(THOUSANDS, ".")} ₫`;
const vnd = formatVnd;

export interface AdNamesInput {
  sku: string;
  /** `page_code` of the fanpage in sop/fanpages.json. */
  page_code: string;
  now: string;
  /** Video of the post, relative path in the SKU folder (e.g. `video/01.mp4`). */
  video_file: string;
  sku_pattern?: string | null;
}

export type AdNamesResult = { ok: true; campaign: string; adset: string; ad: string; message_template: string } | Failure;

/** `DDMMYY` of an instant in +07:00; null when the time cannot be read. */
function localDate(now: string): string | null {
  const ms = Date.parse(now);
  if (Number.isNaN(ms)) return null;
  const local = new Date(ms + OFFSET_MS);
  const two = (value: number) => String(value).padStart(PAD, "0");
  return `${two(local.getUTCDate())}${two(local.getUTCMonth() + 1)}${String(local.getUTCFullYear()).slice(-YEAR_DIGITS)}`;
}

/** File name without folder and without its last extension. */
function videoStem(videoFile: string): string {
  const name = videoFile.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return (dot > 0 ? name.slice(0, dot) : dot === 0 ? "" : name).trim();
}

export function adNames(input: AdNamesInput): AdNamesResult {
  const sku = checkSku(input.sku, input.sku_pattern);
  if (typeof sku !== "string") return sku;
  const page = text(input.page_code);
  if (page === "") {
    return fail("ADS_PAGE_CODE_MISSING", `Fanpage của ${sku} chưa có page_code.`, "Ghi page_code cho fanpage đó trong sop/fanpages.json.");
  }
  const stem = videoStem(text(input.video_file));
  if (stem === "") {
    return fail("ADS_VIDEO_MISSING", `Không biết video của quảng cáo ${sku} (video_file "${text(input.video_file)}").`, "Chọn lại video của lượt đăng; tên nhóm lấy theo tên file video.");
  }
  for (const part of [page, stem]) {
    if (part.includes(NAME_PART_FORBIDDEN)) {
      return fail("ADS_NAME_PART_INVALID", `"${part}" có ký tự "|" nên không dùng làm tên camp hay nhóm được.`, "Đổi page_code hoặc tên file video cho không còn ký tự |.");
    }
  }
  const date = localDate(input.now);
  if (date === null) {
    return fail("ADS_TIME_INVALID", `Thời điểm "${input.now}" không đọc được.`, "Báo người phụ trách kỹ thuật: bên gọi phải gửi giờ ISO 8601.");
  }
  const adset = [sku, page, date, stem].join(NAME_SEPARATOR);
  return { ok: true, campaign: [sku, page, CAMPAIGN_SUFFIX].join(NAME_SEPARATOR), adset, ad: adset, message_template: sku };
}

export interface CheckBudgetInput {
  /** `settings.budget_vnd_default` (number or text). */
  budget_vnd?: unknown;
  /** `settings.budget_vnd_cap`; empty refuses every camp. */
  cap_vnd?: unknown;
}

export type CheckBudgetResult = { ok: true; budget_vnd: number; cap_vnd: number } | Failure;

/** A whole positive VND amount, from a number or digits only; null otherwise. */
function wholeVnd(value: unknown): number | null {
  const raw = typeof value === "number" ? value : WHOLE_NUMBER.test(text(value)) ? Number(text(value)) : Number.NaN;
  return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
}

export function checkBudget(input: CheckBudgetInput): CheckBudgetResult {
  if (text(input.cap_vnd) === "") {
    return fail("ADS_BUDGET_CAP_MISSING", "Chưa có trần ngân sách (settings.budget_vnd_cap) nên không tạo camp.", "Bắp Đại Ca ghi budget_vnd_cap (số đồng mỗi ngày) trong bảng settings.");
  }
  const budget = wholeVnd(input.budget_vnd);
  const cap = wholeVnd(input.cap_vnd);
  if (budget === null || cap === null) {
    return fail("ADS_BUDGET_INVALID", `Ngân sách "${text(input.budget_vnd)}" hoặc trần "${text(input.cap_vnd)}" không phải số đồng nguyên dương.`, "Sửa budget_vnd_default và budget_vnd_cap trong settings: chỉ chữ số, không dấu chấm.");
  }
  if (budget > cap) {
    return fail("ADS_BUDGET_OVER_CAP", `Ngân sách ${vnd(budget)} mỗi ngày vượt trần ${vnd(cap)}.`, "Giảm budget_vnd_default hoặc Bắp Đại Ca nâng budget_vnd_cap trong settings.");
  }
  return { ok: true, budget_vnd: budget, cap_vnd: cap };
}

/*
 * Default Messenger ad parameters (P6 Task 8): docs/contracts/launch_meta_pancake.md, "Thông số quảng cáo mặc định" and
 * "Quảng cáo Messenger (P6 Task 4)" C1–C8, decision 0010. Numbers come from settings and the brief only, never from AI.
 */
export const CAMPAIGN_OBJECTIVE = "OUTCOME_ENGAGEMENT";
export const BUYING_TYPE = "AUCTION";
export const AD_STATUS = "ACTIVE";
/** Decision 0010: one value, never switched on error. */
export const OPTIMIZATION_GOAL = "CONVERSATIONS";
export const DESTINATION_TYPE = "MESSENGER";
export const BILLING_EVENT = "IMPRESSIONS";
export const BID_STRATEGY = "LOWEST_COST_WITHOUT_CAP";
export const TARGET_COUNTRIES: readonly string[] = ["KH"];
export const LOCATION_TYPES: readonly string[] = ["home", "recent"];
export const BRAND_SAFETY_LEVELS: readonly string[] = ["FACEBOOK_RELAXED"];
export const PUBLISHER_PLATFORMS: readonly string[] = ["facebook"];
export const DEVICE_PLATFORMS: readonly string[] = ["mobile"];
export const FACEBOOK_POSITIONS: readonly string[] = ["feed", "facebook_reels", "instream_video", "facebook_reels_overlay"];
export const CTA_TYPE = "MESSAGE_PAGE";
export const OPT_OUT = "OPT_OUT";
/**
 * Advantage+ creative enhancements to turn off one by one (no bundle switch; `standard_enhancements` opt-in deprecated since v22.0).
 * Video and general keys of the "Advantage+ creative / get started" page (checked 2026-12-03); image-only keys are left out.
 */
export const CREATIVE_FEATURES_OFF: readonly string[] = [
  "adapt_to_placement",
  "add_text_overlay",
  "creative_stickers",
  "description_automation",
  "enhance_cta",
  "inline_comment",
  "media_type_automation",
  "pac_relaxation",
  "product_extensions",
  "reveal_details_over_time",
  "text_optimizations",
  "text_translation",
  "translate_voiceover",
  "video_auto_crop",
  "video_filtering",
  "video_uncrop",
];
export const AGE_MIN_LIMIT = 18;
export const AGE_MAX_LIMIT = 65;
const ACT_PREFIX = "act_";
const STORY_ID_SEPARATOR = "_";
const DIGITS = /^\d+$/;
/** Meta `genders`: 1 male, 2 female; `all` sends no `genders`. */
const META_GENDERS: Readonly<Record<string, number[] | null>> = { male: [1], female: [2], all: null };
const FEMALE = "female";
const ALL_GENDERS = "all";
/** sop/message_template.md: the greeting of the template, female SKUs greet "បងស្រី". */
export const GREETING_DEFAULT_KM = "សួស្តីបងៗ {{user_full_name}}!";
export const GREETING_FEMALE_KM = "សួស្តីបងស្រី {{user_full_name}}!";
const WELCOME_EDITOR = { type: "VISUAL_EDITOR", version: 2, landing_screen_type: "welcome_message", media_type: "text", surface: "create_SponsoredMessage_ad" } as const;
const ICE_BREAKERS = "ice_breakers";
const TEMPLATE_VERSION = 1;
/** M2: a saved template (welcome message flow) for Messenger only; the one question is a text quick reply. */
const TEMPLATE_PLATFORMS: readonly string[] = ["messenger"];
const QUICK_REPLY_TEXT = "text";

export interface AdPlanPage {
  page_code?: string | null;
  facebook_page_id?: string | null;
  ad_account_id?: string | null;
}

export interface AdPlanInput {
  sku: string;
  /** The fanpage entry of sop/fanpages.json. */
  page: AdPlanPage;
  /** ID of the posted post (the "ID bài viết" of Ads Manager), or `PAGEID_POSTID`; not the video id. */
  post_id?: string | null;
  /**
   * Q2 (Task 11): the video id when the post id is not known yet (a Reel or video post: post_history keeps the video id).
   * The plan then has no story id and `post_lookup` names the video; the caller reads its post id and plans again. Never with post_id.
   */
  video_id?: string | null;
  video_file: string;
  now: string;
  brief?: { age_min?: unknown; age_max?: unknown; gender?: unknown; ad_age_min?: unknown; ad_age_max?: unknown; ad_gender?: unknown } | null;
  settings?: Readonly<Record<string, unknown>> | null;
  /** id of the saved message template named SKU (Task 9/10 lookup); absent: the welcome message carries no template. */
  template_id?: string | null;
  sku_pattern?: string | null;
  /**
   * `settings.meta_dry_run` of meta_ads (P6 Task 12). Only a dry run accepts `post_id = DRY_RUN`: the camp of a post that was only
   * dry-run (no real post id exists) is written to the dry-run file with story id `<PAGE_ID>_DRY_RUN`; a real run refuses it.
   */
  dry_run?: boolean | null;
}

export interface AdPlan {
  ok: true;
  ad_account: string;
  page_id: string;
  names: { campaign: string; adset: string; ad: string; message_template: string };
  budget_vnd: number;
  campaign: Record<string, unknown>;
  adset: { name: string; targeting: Record<string, unknown> } & Record<string, unknown>;
  creative: {
    /** `<PAGE_ID>_<POST_ID>`; null while only the video id is known (`post_lookup`). */
    object_story_id: string | null;
    page_welcome_message: string;
    degrees_of_freedom_spec: { creative_features_spec: Record<string, { enroll_status: string }> };
  } & Record<string, unknown>;
  /** Q2: the post id of this video must be read on Meta before any camp step (real run); the dry-run file records it. */
  post_lookup: { video_id: string } | null;
  ad: { name: string; status: string };
  /** Body of `POST /<PAGE_ID>/welcome_message_flows` when no template named SKU exists (M2, sop/message_template.md; Task 10). */
  message_template: MessageTemplateBody;
}

export interface MessageTemplateBody {
  name: string;
  eligible_platforms: string[];
  welcome_message_flow: { message: { text: string; quick_replies: { content_type: string; title: string; payload: string }[] } }[];
}

export type AdPlanResult = AdPlan | Failure;

function age(value: unknown, fallback: unknown): number | null {
  const raw = text(value) === "" ? text(fallback) : text(value);
  return DIGITS.test(raw) ? Number(raw) : null;
}

function storyId(pageId: string, postId: string): string | null {
  const raw = text(postId);
  if (DIGITS.test(raw)) return `${pageId}${STORY_ID_SEPARATOR}${raw}`;
  const [owner, post, ...rest] = raw.split(STORY_ID_SEPARATOR);
  return rest.length === 0 && owner === pageId && DIGITS.test(post ?? "") ? raw : null;
}

type PostRef = { ok: true; story: string; video_id: null } | { ok: true; story: null; video_id: string } | Failure;

/** The post of the creative: a post id (story id now), or a video id whose post id is read later (Q2); never both, never a guess. */
function postRefOf(sku: string, pageId: string, postId: unknown, videoId: unknown, dryRun: boolean): PostRef {
  const post = text(postId);
  const video = text(videoId);
  if (post === DRY_RUN_EXTERNAL_ID && video === "") {
    if (dryRun) return { ok: true, story: `${pageId}${STORY_ID_SEPARATOR}${DRY_RUN_EXTERNAL_ID}`, video_id: null };
    return fail("ADS_POST_ID_INVALID", `Task quảng cáo của ${sku} chỉ có bài chạy thử (${DRY_RUN_EXTERNAL_ID}), chưa có bài thật trên trang ${pageId}.`, "Chạy thật cần bài đã đăng thật: đăng bài thật trước (tắt chạy thử), hệ thống không đoán bài.");
  }
  if (post !== "" && video !== "") {
    return fail("ADS_POST_REF_AMBIGUOUS", `Task quảng cáo của ${sku} có cả mã bài "${post}" lẫn mã video "${video}"; không biết dùng cái nào.`, "Báo người phụ trách kỹ thuật: bên gọi gửi post_id (ID bài viết) hoặc video_id (mã video trong post_history), không gửi cả hai.");
  }
  if (post !== "") {
    const story = storyId(pageId, post);
    if (story === null) {
      return fail("ADS_POST_ID_INVALID", `Mã bài "${post}" của ${sku} không phải ID bài viết của trang ${pageId}.`, "Dùng ID bài viết (cột ID bài viết trong trình quản lý quảng cáo), không dùng mã video.");
    }
    return { ok: true, story, video_id: null };
  }
  if (DIGITS.test(video)) return { ok: true, story: null, video_id: video };
  return fail("ADS_POST_ID_INVALID", `Task quảng cáo của ${sku} không có ID bài viết hay mã video dùng được ("${video}").`, "Gửi post_id (ID bài viết) hoặc video_id (chỉ chữ số) của bài đã đăng; hệ thống không đoán bài.");
}

/** sop/message_template.md: name = SKU, text-only greeting, exactly one question = SKU (no automatic answer, no attachment). */
function messageTemplate(sku: string, greeting: string): MessageTemplateBody {
  return {
    name: sku,
    eligible_platforms: [...TEMPLATE_PLATFORMS],
    welcome_message_flow: [{ message: { text: greeting, quick_replies: [{ content_type: QUICK_REPLY_TEXT, title: sku, payload: sku }] } }],
  };
}

function welcomeMessage(sku: string, greeting: string, templateId: string): string {
  return JSON.stringify({
    ...WELCOME_EDITOR,
    text_format: {
      customer_action_type: ICE_BREAKERS,
      message: { ice_breakers: [{ title: sku, response: null }], text: greeting },
      // sop/message_template.md: exactly one question, the SKU; Meta AI never adds its own.
      ai_generated_icebreaker_toggle_enabled: false,
    },
    user_edit: true,
    ...(templateId === "" ? {} : { template_id: templateId, template_version: TEMPLATE_VERSION }),
  });
}

export function adPlan(input: AdPlanInput): AdPlanResult {
  const names = adNames({ sku: input.sku, page_code: text(input.page.page_code), now: input.now, video_file: input.video_file, sku_pattern: input.sku_pattern });
  if (!names.ok) return names;
  const { ok: _ok, ...nameSet } = names;
  const sku = names.message_template;
  const pageId = text(input.page.facebook_page_id);
  if (pageId === "") {
    return fail("ADS_PAGE_ID_MISSING", `Fanpage ${text(input.page.page_code)} chưa có facebook_page_id.`, "Ghi facebook_page_id cho fanpage đó trong sop/fanpages.json.");
  }
  const account = text(input.page.ad_account_id).replace(new RegExp(`^${ACT_PREFIX}`), "");
  if (account === "") {
    return fail("ADS_AD_ACCOUNT_MISSING", `Fanpage ${text(input.page.page_code)} chưa có tài khoản quảng cáo.`, "Ghi ad_account_id (chỉ số, không cần act_) cho fanpage đó trong sop/fanpages.json.");
  }
  const postRef = postRefOf(sku, pageId, input.post_id, input.video_id, input.dry_run === true);
  if (!postRef.ok) return postRef;
  const settings = input.settings ?? {};
  const brief = input.brief ?? {};
  // Targeting is the buyer: the settings ages and every gender (Bắp Đại Ca 2026-12-04). The brief's age and gender are the
  // product's user, guessed by AI (H0807, a kids watch: 13-14); they only pick the greeting, never the audience.
  // product_info's ad_age_min / ad_age_max / ad_gender (INT-3) come first, each falling back to the settings.
  const ageMin = age(brief.ad_age_min, settings.age_min_default);
  const ageMax = age(brief.ad_age_max, settings.age_max_default);
  if (ageMin === null || ageMax === null || ageMin < AGE_MIN_LIMIT || ageMax > AGE_MAX_LIMIT || ageMin > ageMax) {
    return fail("ADS_AGE_INVALID", `Tuổi quảng cáo ${text(brief.ad_age_min) || text(settings.age_min_default)}–${text(brief.ad_age_max) || text(settings.age_max_default)} của ${sku} không hợp lệ.`, `Sửa ad_age_min / ad_age_max trong product_info.txt hoặc age_min_default / age_max_default trong settings: từ ${AGE_MIN_LIMIT} đến ${AGE_MAX_LIMIT}, tuổi nhỏ không lớn hơn tuổi lớn.`);
  }
  const adGender = text(brief.ad_gender).toLowerCase() || ALL_GENDERS;
  if (!(adGender in META_GENDERS)) {
    return fail("ADS_GENDER_INVALID", `Giới tính quảng cáo "${text(brief.ad_gender)}" của ${sku} không hiểu được.`, "Ghi ad_gender: tất cả, nam hoặc nữ trong product_info.txt.");
  }
  const genders = META_GENDERS[adGender];
  const genderKey = adGender === FEMALE || text(brief.gender).toLowerCase() === FEMALE ? FEMALE : ALL_GENDERS;
  const budget = checkBudget({ budget_vnd: settings.budget_vnd_default, cap_vnd: settings.budget_vnd_cap });
  if (!budget.ok) return budget;
  const greeting = genderKey === "female" ? GREETING_FEMALE_KM : GREETING_DEFAULT_KM;
  return {
    ok: true,
    ad_account: `${ACT_PREFIX}${account}`,
    page_id: pageId,
    names: nameSet,
    budget_vnd: budget.budget_vnd,
    campaign: {
      name: names.campaign,
      objective: CAMPAIGN_OBJECTIVE,
      buying_type: BUYING_TYPE,
      status: AD_STATUS,
      special_ad_categories: [],
      is_adset_budget_sharing_enabled: false,
    },
    adset: {
      name: names.adset,
      status: AD_STATUS,
      destination_type: DESTINATION_TYPE,
      optimization_goal: OPTIMIZATION_GOAL,
      billing_event: BILLING_EVENT,
      bid_strategy: BID_STRATEGY,
      promoted_object: { page_id: pageId },
      daily_budget: budget.budget_vnd,
      targeting: {
        geo_locations: { countries: [...TARGET_COUNTRIES], location_types: [...LOCATION_TYPES] },
        age_min: ageMin,
        age_max: ageMax,
        ...(genders ? { genders: [...genders] } : {}),
        brand_safety_content_filter_levels: [...BRAND_SAFETY_LEVELS],
        targeting_automation: { advantage_audience: 0 },
        publisher_platforms: [...PUBLISHER_PLATFORMS],
        device_platforms: [...DEVICE_PLATFORMS],
        facebook_positions: [...FACEBOOK_POSITIONS],
      },
    },
    creative: {
      name: names.ad,
      object_story_id: postRef.story,
      call_to_action: { type: CTA_TYPE, value: { app_destination: DESTINATION_TYPE } },
      page_welcome_message: welcomeMessage(sku, greeting, text(input.template_id)),
      contextual_multi_ads: { enroll_status: OPT_OUT },
      degrees_of_freedom_spec: { creative_features_spec: Object.fromEntries(CREATIVE_FEATURES_OFF.map((key) => [key, { enroll_status: OPT_OUT }])) },
    },
    ad: { name: names.ad, status: AD_STATUS },
    message_template: messageTemplate(sku, greeting),
    post_lookup: postRef.story === null ? { video_id: postRef.video_id } : null,
  };
}

/*
 * Name lookup of the camp steps (ADS-1, P6 Task 9; "Đã chốt (Bắp Đại Ca, 2026-12-03)" of launch_meta_pancake.md).
 * The dedupe rule of `outbound_actions` (decideOutbound) first; then Meta's list, read by the caller, compared by EXACT name here.
 * Meta cannot filter its lists by name (rows M2, A1), so the caller sends every item it read (all pages followed).
 */
export const AdStepDecision = {
  /** Done before: use `external_id`; `record` (if any) repairs a `started` row that already has the id. */
  Skip: "skip",
  /** Dry run: nothing goes to Meta, `record` is `done` with `DRY_RUN`. */
  DryRun: "dry_run",
  /** Read Meta's list (every page), then call again with `found`. */
  Lookup: "lookup",
  /** Found by exact name: use `external_id`, write `record` (`done` with that id). */
  Reuse: "reuse",
  /** Write `record` (`started`) first, call Meta, then write `done` with the id. */
  Create: "create",
} as const;
export type AdStepDecision = (typeof AdStepDecision)[keyof typeof AdStepDecision];

/** Camp steps keyed per ads run `NN` (two /ads of one post the same day give the same name, so ids of other runs are not ours). */
export const AD_STEP_RUN_ACTIONS: readonly OutboundAction[] = [OutboundAction.Adset, OutboundAction.Ad];
/** Camp steps shared by every run of the SKU on the fanpage (key without `NN`), always looked up by name before creating. */
export const AD_STEP_SHARED_ACTIONS: readonly OutboundAction[] = [OutboundAction.MessageTemplate, OutboundAction.Campaign];
const AD_STEP_ACTIONS: readonly string[] = [...AD_STEP_SHARED_ACTIONS, ...AD_STEP_RUN_ACTIONS];
/** `effective_status` of an object that cannot be used again: a camp namesake stops the step (Q6), an ad set or ad namesake is ignored (1a). */
export const GONE_STATUSES: readonly string[] = ["ARCHIVED", "DELETED"];
/** States whose `external_id` marks an object as owned by that row's run (failed rows own nothing). */
const OWNING_STATES: readonly string[] = [OutboundState.Done, OutboundState.Started];

/** One item of Meta's list: `/campaigns`, `/adsets`, `/ads` (`id`, `name`, `effective_status`) or `/welcome_message_flows` (`id`, `name`). */
export interface FoundItem {
  id?: string | null;
  name?: string | null;
  effective_status?: string | null;
  [field: string]: unknown;
}

export interface DecideAdStepInput {
  sku: string;
  fanpage: string;
  action: string;
  /** Run `NN` of the `ads` task: required for `adset` / `ad`, refused for `message_template` / `campaign`. */
  run?: number | null;
  /** Exact name on Meta (from /logic/ad-names); the template's name is the SKU and may be left out. */
  name?: string | null;
  /** Every `outbound_actions` row of the SKU on the fanpage (other runs' ids are excluded from the ad set / ad lookup). */
  rows: readonly OutboundRow[];
  dry_run: boolean;
  /** Meta's list after a `lookup` answer; absent or null before it. Refused on a dry run. */
  found?: readonly FoundItem[] | null;
  sku_pattern?: string | null;
}

export interface AdStepResult {
  ok: true;
  action: OutboundAction;
  key: string;
  run: number | null;
  name: string;
  decision: AdStepDecision;
  external_id: string | null;
  /** The `outbound_actions` row to update with `record`; null: insert `record`. */
  row: OutboundRow | null;
  record: OutboundRecord | null;
  dry_run: boolean;
  message_vi: string;
}

export type DecideAdStepResult = AdStepResult | Failure;

/** adNames: camp `SKU | PAGE | Mess` (3 parts), ad set and ad `SKU | PAGE | DDMMYY | stem` (4 parts); no part holds `|`. */
const CAMPAIGN_NAME_PARTS = 3;
const ADSET_NAME_PARTS = 4;

/** The name this step looks up, or null when it is not a name of that kind for this SKU. */
function stepName(action: OutboundAction, sku: string, name: string): string | null {
  if (action === OutboundAction.MessageTemplate) return name === "" || name === sku ? sku : null;
  const parts = name.split(NAME_SEPARATOR);
  if (parts[0] !== sku || parts.some((part) => part === "" || part.includes(NAME_PART_FORBIDDEN))) return null;
  if (action === OutboundAction.Campaign) return parts.length === CAMPAIGN_NAME_PARTS && parts[CAMPAIGN_NAME_PARTS - 1] === CAMPAIGN_SUFFIX ? name : null;
  return parts.length === ADSET_NAME_PARTS ? name : null;
}

/** Ids recorded by rows of other keys (other runs): those objects belong to them, not to this run. */
function idsOfOtherRuns(rows: readonly OutboundRow[], key: string): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    const id = text(row.external_id);
    if (text(row.idempotency_key) !== key && OWNING_STATES.includes(text(row.state)) && id !== "" && id !== DRY_RUN_EXTERNAL_ID) {
      ids.add(id);
    }
  }
  return ids;
}

/** Items named exactly `name`, once per id. */
function exactMatches(found: readonly FoundItem[], name: string): FoundItem[] {
  const byId = new Map<string, FoundItem>();
  for (const item of found) {
    const id = text(item.id);
    if (id !== "" && item.name === name && !byId.has(id)) byId.set(id, item);
  }
  return [...byId.values()];
}

const isGone = (item: FoundItem) => GONE_STATUSES.includes(text(item.effective_status).toUpperCase());
const idList = (items: readonly FoundItem[]) => items.map((item) => text(item.id)).join(", ");

export function decideAdStep(input: DecideAdStepInput): DecideAdStepResult {
  const actionText = text(input.action);
  if (!AD_STEP_ACTIONS.includes(actionText)) {
    return fail("ADS_STEP_ACTION_INVALID", `"${actionText}" không phải bước của camp.`, `Dùng một trong: ${AD_STEP_ACTIONS.join(", ")}.`);
  }
  const action = actionText as OutboundAction;
  const perRun = AD_STEP_RUN_ACTIONS.includes(action);
  const run = input.run ?? null;
  if (perRun && run === null) {
    return fail("ADS_STEP_RUN_MISSING", `Bước ${action} thiếu lượt của task ads.`, "Báo người phụ trách kỹ thuật: workflow phải gửi run (lượt NN của task ads).");
  }
  if (!perRun && run !== null) {
    return fail("ADS_STEP_RUN_UNSUPPORTED", `Bước ${action} dùng chung cho mọi lượt nên không theo lượt.`, `Chỉ gửi run cho ${AD_STEP_RUN_ACTIONS.join(", ")}.`);
  }
  const keyed = outboundKey({ sku: input.sku, fanpage: input.fanpage, action, seq: run, sku_pattern: input.sku_pattern });
  if (!keyed.ok) return keyed;
  const name = stepName(action, keyed.sku, input.name ?? "");
  if (name === null) {
    return fail("ADS_STEP_NAME_INVALID", `Tên "${input.name ?? ""}" không phải tên ${action} của ${keyed.sku}.`, "Báo người phụ trách kỹ thuật: lấy tên từ /logic/ad-names (camp kết thúc bằng | Mess, nhóm và quảng cáo có ngày + video, mẫu = SKU).");
  }
  if (input.dry_run && input.found != null) {
    return fail("ADS_LOOKUP_IN_DRY_RUN", `Chạy thử ${keyed.key} không được tra Meta nhưng lại có kết quả tra.`, "Báo người phụ trách kỹ thuật: khi chạy thử, workflow không gọi node Meta nào.");
  }
  const base = decideOutbound({ sku: keyed.sku, fanpage: keyed.fanpage, action, seq: run, sku_pattern: input.sku_pattern, rows: input.rows, dry_run: input.dry_run });
  if (!base.ok) return base;

  const answer = (decision: AdStepDecision, external_id: string | null, row: OutboundRow | null, record: OutboundRecord | null, message_vi: string): AdStepResult => ({
    ok: true,
    action,
    key: base.key,
    run,
    name,
    decision,
    external_id,
    row,
    record,
    dry_run: input.dry_run,
    message_vi,
  });
  const record = (state: OutboundState, external_id: string): OutboundRecord => ({ idempotency_key: base.key, sku: keyed.sku, fanpage: keyed.fanpage, action, state, external_id });

  if (base.decision === OutboundDecision.Skip) {
    return answer(AdStepDecision.Skip, base.external_id, base.row, base.record, base.message_vi);
  }
  if (input.dry_run) {
    // A real `started` row stays as it is (a real run still looks it up); the DRY_RUN row is inserted beside it.
    const row = base.decision === OutboundDecision.Lookup ? null : base.row;
    return answer(AdStepDecision.DryRun, DRY_RUN_EXTERNAL_ID, row, record(OutboundState.Done, DRY_RUN_EXTERNAL_ID), `Chạy thử ${base.key} "${name}": không tra, không gửi Meta, ghi done với mã ${DRY_RUN_EXTERNAL_ID}.`);
  }
  // 2a (Bắp Đại Ca 2026-12-03): after a failed attempt Meta may have created the object anyway, so look it up before creating again.
  const lastFailed = text(base.row?.state) === OutboundState.Failed;
  const mustLookUp = base.decision === OutboundDecision.Lookup || !perRun || lastFailed;
  if (!mustLookUp) {
    return answer(AdStepDecision.Create, null, base.row, base.record, base.message_vi);
  }
  if (input.found == null) {
    return answer(AdStepDecision.Lookup, null, base.row, null, `Tra ${action} tên đúng "${name}" trên Meta (đọc hết các trang) trước khi tạo ${base.key}.`);
  }
  return pickByName(input.found, base, { action, name, perRun, rows: input.rows }, answer, record);
}

type Answer = (decision: AdStepDecision, external_id: string | null, row: OutboundRow | null, record: OutboundRecord | null, message_vi: string) => AdStepResult;
type MakeRecord = (state: OutboundState, external_id: string) => OutboundRecord;

function pickByName(
  found: readonly FoundItem[],
  base: OutboundDecisionResult,
  step: { action: OutboundAction; name: string; perRun: boolean; rows: readonly OutboundRow[] },
  answer: Answer,
  record: MakeRecord,
): DecideAdStepResult {
  const { action, name } = step;
  const others = step.perRun ? idsOfOtherRuns(step.rows, base.key) : new Set<string>();
  const named = exactMatches(found, name).filter((item) => !others.has(text(item.id)));
  // An archived or deleted namesake is never reused: Q6 stops for a camp; 1a (2026-12-03) creates a new ad set or ad.
  const usable = named.filter((item) => !isGone(item));
  if (usable.length > 1) {
    return fail(
      "ADS_LOOKUP_NAME_DUPLICATE",
      `Có ${usable.length} ${action} cùng tên "${name}" trên Meta (mã ${idList(usable)}); không biết dùng cái nào nên dừng.`,
      "Bắp Đại Ca giữ lại một cái (đổi tên hoặc xoá các cái thừa trong trình quản lý quảng cáo) rồi /retry.",
    );
  }
  if (action === OutboundAction.Campaign && usable.length === 0 && named.length > 0) {
    return fail(
      "ADS_CAMPAIGN_ARCHIVED",
      `Camp "${name}" chỉ còn bản đã lưu trữ hoặc đã xoá (mã ${idList(named)}); không tạo camp mới cùng tên.`,
      "Bắp Đại Ca khôi phục camp đó trong trình quản lý quảng cáo (hoặc đổi tên nó) rồi /retry.",
    );
  }
  const [hit] = usable;
  if (hit) {
    const id = text(hit.id);
    return answer(AdStepDecision.Reuse, id, base.row, record(OutboundState.Done, id), `Đã có ${action} "${name}" (mã ${id}): dùng lại, ghi done cho ${base.key}.`);
  }
  return answer(AdStepDecision.Create, null, base.row, record(OutboundState.Started, ""), `Chưa có ${action} "${name}": ghi started cho ${base.key}, gọi Meta, rồi ghi done kèm mã trả về.`);
}
