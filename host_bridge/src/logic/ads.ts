/**
 * Ad names and the daily budget cap (ADS-1, AD-1; P6 Task 7). Pure; `now` is always passed in.
 * Camp `SKU | PAGE | Mess`; ad set and ad `SKU | PAGE | DDMMYY | <video file stem>`; message template = SKU (sop/message_template.md).
 * The budget is whole VND: VND has no minor unit in the Marketing API, so no factor and no minimum (P6 Task 4).
 */
import type { LogicIssue } from "./issue.js";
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
const vnd = (value: number): string => `${String(value).replace(THOUSANDS, ".")} ₫`;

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
/** sop/message_template.md: the greeting of the template, female SKUs greet "បងស្រី". */
export const GREETING_DEFAULT_KM = "សួស្តីបងៗ {{user_full_name}}!";
export const GREETING_FEMALE_KM = "សួស្តីបងស្រី {{user_full_name}}!";
const WELCOME_EDITOR = { type: "VISUAL_EDITOR", version: 2, landing_screen_type: "welcome_message", media_type: "text", surface: "create_SponsoredMessage_ad" } as const;
const ICE_BREAKERS = "ice_breakers";
const TEMPLATE_VERSION = 1;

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
  post_id: string;
  video_file: string;
  now: string;
  brief?: { age_min?: unknown; age_max?: unknown; gender?: unknown } | null;
  settings?: Readonly<Record<string, unknown>> | null;
  /** id of the saved message template named SKU (Task 9/10 lookup); absent: the welcome message carries no template. */
  template_id?: string | null;
  sku_pattern?: string | null;
}

export interface AdPlan {
  ok: true;
  ad_account: string;
  page_id: string;
  names: { campaign: string; adset: string; ad: string; message_template: string };
  budget_vnd: number;
  campaign: Record<string, unknown>;
  adset: { name: string; targeting: Record<string, unknown> } & Record<string, unknown>;
  creative: { page_welcome_message: string; degrees_of_freedom_spec: { creative_features_spec: Record<string, { enroll_status: string }> } } & Record<string, unknown>;
  ad: { name: string; status: string };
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
  const story = storyId(pageId, input.post_id);
  if (story === null) {
    return fail("ADS_POST_ID_INVALID", `Mã bài "${text(input.post_id)}" của ${sku} không phải ID bài viết của trang ${pageId}.`, "Dùng ID bài viết (cột ID bài viết trong trình quản lý quảng cáo), không dùng mã video.");
  }
  const settings = input.settings ?? {};
  const brief = input.brief ?? {};
  const ageMin = age(brief.age_min, settings.age_min_default);
  const ageMax = age(brief.age_max, settings.age_max_default);
  if (ageMin === null || ageMax === null || ageMin < AGE_MIN_LIMIT || ageMax > AGE_MAX_LIMIT || ageMin > ageMax) {
    return fail("ADS_AGE_INVALID", `Tuổi ${text(brief.age_min) || text(settings.age_min_default)}–${text(brief.age_max) || text(settings.age_max_default)} của ${sku} không hợp lệ.`, `Sửa tuổi trong brief hoặc age_min_default / age_max_default: từ ${AGE_MIN_LIMIT} đến ${AGE_MAX_LIMIT}, tuổi nhỏ không lớn hơn tuổi lớn.`);
  }
  const genderKey = text(brief.gender).toLowerCase() || "all";
  if (!(genderKey in META_GENDERS)) {
    return fail("ADS_GENDER_INVALID", `Giới tính "${text(brief.gender)}" trong brief của ${sku} không hiểu được.`, "Ghi gender: all, male hoặc female trong brief.");
  }
  const genders = META_GENDERS[genderKey];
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
      object_story_id: story,
      call_to_action: { type: CTA_TYPE, value: { app_destination: DESTINATION_TYPE } },
      page_welcome_message: welcomeMessage(sku, greeting, text(input.template_id)),
      contextual_multi_ads: { enroll_status: OPT_OUT },
      degrees_of_freedom_spec: { creative_features_spec: Object.fromEntries(CREATIVE_FEATURES_OFF.map((key) => [key, { enroll_status: OPT_OUT }])) },
    },
    ad: { name: names.ad, status: AD_STATUS },
  };
}
