/**
 * meta_ads (ADS-1, P6 Task 10): reads the Meta replies of the camp steps and shapes the dry-run file. Pure; `now` is passed in.
 * The workflow relays each Meta answer as `{ stage, relay }` (the shape of meta_page_post, P5) and only follows the answer here:
 * check the same post again or go on (M4), read the next page of a list or stop (A1, M2), keep the id of what Meta created.
 */
import type { AdPlan } from "./ads.js";
import type { LogicIssue } from "./issue.js";
import { DRY_RUN_DIR, GRAPH_API_BASE } from "./launch.js";
import { OutboundAction } from "./outbound.js";
import { toScheduleIso } from "./schedule.js";
import { checkSku } from "./tasks.js";

/** M4: how many times the same post is checked before the ads task is blocked, and the pause between two checks. */
export const POST_CHECK_MAX_ATTEMPTS = 10;
export const POST_CHECK_WAIT_SECONDS = 60;
/** A list read 100 items a page; past this many pages the lookup stops (the account is not what the system expects). */
export const MAX_LOOKUP_PAGES = 50;
const LOOKUP_PAGE_SIZE = 100;
const SECONDS_PER_MINUTE = 60;
const RUN_MIN = 1;
const RUN_MAX = 99;
const PAD = 2;
const DRY_RUN_PREFIX = "dry_run_";
const DRY_RUN_ADS_SUFFIX = "_ads_";
const META_STAGE = "meta";
const PAGE_TOKEN_STAGE = "page_token";
const INPUT_STAGE = "input";
const HTTP_OK = 200;

export const AdMetaOp = { PostCheck: "post_check", List: "list", Create: "create" } as const;
export type AdMetaOp = (typeof AdMetaOp)[keyof typeof AdMetaOp];

type Failure = { ok: false; error: LogicIssue };
const fail = (code: string, message_vi: string, action_vi: string): Failure => ({ ok: false, error: { code, message_vi, action_vi } });
const text = (value: unknown): string => (value === null || value === undefined ? "" : String(value).trim());
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** One Meta answer as the workflow relays it: never a token, never a paging link (only the `after` cursor). */
export interface MetaRelay {
  statusCode?: number | null;
  body?: Record<string, unknown> | null;
  error?: { message?: string | null } | null;
}

export interface AdMetaReplyInput {
  op: AdMetaOp;
  /** Step of the list or the creation (`message_template`, `campaign`, `adset`, `ad`): only for the messages. */
  action?: string | null;
  /** post_check: the number of the check just made (1 = first). */
  attempt?: number | null;
  /** list: pages read before this one (0 = this is the first page). */
  page?: number | null;
  /** list: the items of the pages read before. */
  found?: readonly { id: string; name?: string | null; effective_status?: string | null }[] | null;
  /** `meta` (Meta answered or the call failed), `page_token` or `input` (meta_page_post sent nothing to Meta). */
  stage: string;
  relay: MetaRelay | null;
}

export interface ListedItem {
  id: string;
  name: string | null;
  effective_status: string | null;
}

export type AdMetaReplyResult =
  | { ok: true; op: "post_check"; next: "go"; attempt: number; message_vi: string }
  | { ok: true; op: "post_check"; next: "wait"; attempt: number; wait_seconds: number; message_vi: string }
  | { ok: true; op: "list"; next: "more" | "done"; page: number; after: string | null; found: ListedItem[] }
  | { ok: true; op: "create"; external_id: string }
  | Failure;

const STEP_LABEL_VI: Readonly<Record<string, string>> = {
  [OutboundAction.MessageTemplate]: "mẫu tin nhắn",
  [OutboundAction.Campaign]: "camp",
  [OutboundAction.Adset]: "nhóm quảng cáo",
  [OutboundAction.Ad]: "quảng cáo",
};
const labelOf = (action: unknown): string => STEP_LABEL_VI[text(action)] ?? (text(action) || "đối tượng");

/** Why an answer is not what the step needs, in Vietnamese (Meta's own message kept, no token: the relay hid them). */
function reasonOf(stage: string, relay: MetaRelay | null): string {
  const body = relay?.body ?? null;
  const metaError = isObject(body?.error) ? body.error : null;
  const prefix = stage === PAGE_TOKEN_STAGE ? "không lấy được Page token: " : "";
  if (metaError) {
    const code = text(metaError.code);
    const sub = text(metaError.error_subcode);
    return `${prefix}Meta báo lỗi #${code || "?"}${sub ? `/${sub}` : ""}: ${text(metaError.message) || "không có nội dung"}`;
  }
  const network = text(relay?.error?.message);
  if (network !== "") return `${prefix}lỗi mạng hoặc n8n: ${network}`;
  const status = relay?.statusCode;
  return `${prefix}${status === null || status === undefined ? "không có trả lời" : `HTTP ${status}`}`;
}

const answered = (stage: string, relay: MetaRelay | null): relay is MetaRelay & { body: Record<string, unknown> } =>
  stage === META_STAGE && relay?.statusCode === HTTP_OK && isObject(relay.body) && !isObject(relay.body.error);

function postCheck(input: AdMetaReplyInput): AdMetaReplyResult {
  const attempt = input.attempt ?? 0;
  if (!Number.isInteger(attempt) || attempt < 1) {
    return fail("ADS_META_REPLY_INVALID", `Lần kiểm bài "${text(input.attempt)}" không hợp lệ.`, "Báo người phụ trách kỹ thuật: meta_ads phải gửi attempt từ 1.");
  }
  const { stage, relay } = input;
  if (answered(stage, relay)) {
    const id = text(relay.body.id);
    const promotable = text(relay.body.promotable_id);
    if (id !== "" && relay.body.is_eligible_for_promotion === true) {
      if (promotable !== "" && promotable !== id) {
        return fail(
          "ADS_POST_PROMOTABLE_ID",
          `Meta chỉ cho quảng cáo bài ${id} qua mã khác (${promotable}); hệ thống không tự đổi mã bài.`,
          "Bắp Đại Ca xem bài trên trang và báo người phụ trách kỹ thuật mã nào đúng; không chọn bài khác.",
        );
      }
      return { ok: true, op: AdMetaOp.PostCheck, next: "go", attempt, message_vi: `Bài ${id} còn trên trang và quảng cáo được.` };
    }
  }
  const reason = answered(stage, relay) ? `Meta trả is_eligible_for_promotion = ${text(relay.body.is_eligible_for_promotion) || "trống"}` : reasonOf(stage, relay);
  if (attempt >= POST_CHECK_MAX_ATTEMPTS) {
    const minutes = Math.round(((POST_CHECK_MAX_ATTEMPTS - 1) * POST_CHECK_WAIT_SECONDS) / SECONDS_PER_MINUTE);
    return fail(
      "ADS_POST_NOT_PROMOTABLE",
      `Sau ${POST_CHECK_MAX_ATTEMPTS} lần kiểm (khoảng ${minutes} phút), bài vẫn chưa quảng cáo được (${reason}).`,
      "Bắp Đại Ca mở bài trên trang kiểm bài còn không, có bị gỡ hay hạn chế không; hệ thống không tự chọn bài khác.",
    );
  }
  return {
    ok: true,
    op: AdMetaOp.PostCheck,
    next: "wait",
    attempt: attempt + 1,
    wait_seconds: POST_CHECK_WAIT_SECONDS,
    message_vi: `Bài chưa quảng cáo được (${reason}); kiểm lại đúng bài này sau ${POST_CHECK_WAIT_SECONDS} giây (lần ${attempt + 1}/${POST_CHECK_MAX_ATTEMPTS}).`,
  };
}

function listed(item: unknown): ListedItem | null {
  if (!isObject(item)) return null;
  const id = text(item.id);
  if (id === "") return null;
  const name = typeof item.name === "string" ? item.name : null;
  const status = text(item.effective_status);
  return { id, name, effective_status: status === "" ? null : status };
}

function listPage(input: AdMetaReplyInput): AdMetaReplyResult {
  const label = labelOf(input.action);
  const { stage, relay } = input;
  if (!answered(stage, relay) || !Array.isArray(relay.body.data)) {
    return fail(
      "ADS_LOOKUP_FAILED",
      `Không đọc được danh sách ${label} trên Meta để tra tên (${reasonOf(stage, relay)}); chưa tạo gì mới.`,
      "Kiểm quyền của System User (tài khoản quảng cáo, Page) rồi /retry.",
    );
  }
  const before = (input.found ?? []).map(listed).filter((item): item is ListedItem => item !== null);
  const items = relay.body.data.map(listed).filter((item): item is ListedItem => item !== null);
  const page = Math.max(0, Math.floor(input.page ?? 0)) + 1;
  const paging = isObject(relay.body.paging) ? relay.body.paging : {};
  const after = text(paging.after);
  const more = paging.has_next === true && after !== "";
  if (more && page >= MAX_LOOKUP_PAGES) {
    return fail(
      "ADS_LOOKUP_TOO_MANY_PAGES",
      `Danh sách ${label} trên Meta dài hơn ${MAX_LOOKUP_PAGES * LOOKUP_PAGE_SIZE} mục; hệ thống dừng tra tên để không đọc mãi.`,
      "Bắp Đại Ca dọn bớt (lưu trữ hoặc xoá) các mục cũ trong trình quản lý quảng cáo rồi /retry.",
    );
  }
  return { ok: true, op: AdMetaOp.List, next: more ? "more" : "done", page, after: more ? after : null, found: [...before, ...items] };
}

function created(input: AdMetaReplyInput): AdMetaReplyResult {
  const label = labelOf(input.action);
  const { stage, relay } = input;
  if (stage === PAGE_TOKEN_STAGE) {
    return fail("ADS_PAGE_TOKEN_FAILED", `Không lấy được Page token nên chưa gửi lệnh tạo ${label} (${reasonOf(stage, relay)}).`, "Kiểm credential meta_system_user và quyền trên fanpage rồi /retry.");
  }
  if (answered(stage, relay)) {
    const id = text(relay.body.id) || text(relay.body.flow_id);
    if (id !== "") return { ok: true, op: AdMetaOp.Create, external_id: id };
  }
  if (stage === META_STAGE && isObject(relay?.body?.error)) {
    return fail("ADS_CREATE_REFUSED", `Meta từ chối tạo ${label} (${reasonOf(stage, relay)}).`, "Sửa theo lỗi Meta (quyền, tham số) rồi /retry; hệ thống không tự đổi tham số hay mục tiêu.");
  }
  return fail(
    "ADS_CREATE_UNCLEAR",
    `Không rõ Meta đã tạo ${label} chưa (${answered(stage, relay) ? "trả lời không có mã" : reasonOf(stage, relay)}).`,
    "/retry: hệ thống tra tên trên Meta trước, có rồi thì dùng lại, không tạo trùng.",
  );
}

export function adMetaReply(input: AdMetaReplyInput): AdMetaReplyResult {
  if (input.stage === INPUT_STAGE) {
    return fail("ADS_META_INPUT", `meta_page_post không gửi gì cho Meta: ${text(input.relay?.error?.message) || "yêu cầu sai"}.`, "Báo người phụ trách kỹ thuật: meta_ads gửi sai yêu cầu cho meta_page_post.");
  }
  switch (input.op) {
    case AdMetaOp.PostCheck:
      return postCheck(input);
    case AdMetaOp.List:
      return listPage(input);
    case AdMetaOp.Create:
      return created(input);
    default:
      return fail("ADS_META_OP_INVALID", `"${text(input.op)}" không phải loại trả lời của meta_ads.`, `Dùng một trong: ${Object.values(AdMetaOp).join(", ")}.`);
  }
}

/** One camp step as /logic/ad-step answered it on a dry run (`dry_run`, or `skip` when a DRY_RUN row is already there). */
export interface DryRunStep {
  action: string;
  key: string;
  decision: string;
  name: string;
  external_id?: string | null;
}

export interface AdDryRunInput {
  sku: string;
  fanpage: string;
  /** Run NN of the `ads` task. */
  run: number;
  now: string;
  /** The answer of /logic/ad-plan. */
  plan: AdPlan;
  steps: readonly DryRunStep[];
  sku_pattern?: string | null;
}

export type AdDryRunResult = { ok: true; path: string; content: Record<string, unknown> } | Failure;

const STEP_ACTIONS: readonly string[] = [OutboundAction.MessageTemplate, OutboundAction.Campaign, OutboundAction.Adset, OutboundAction.Ad];

/** The request a real run sends for a step (Task 11 adds the ad set and the ad). */
function requestOf(action: string, plan: AdPlan): { method: string; url: string; body: unknown } | null {
  if (action === OutboundAction.MessageTemplate) return { method: "POST", url: `${GRAPH_API_BASE}/${plan.page_id}/welcome_message_flows`, body: plan.message_template };
  if (action === OutboundAction.Campaign) return { method: "POST", url: `${GRAPH_API_BASE}/${plan.ad_account}/campaigns`, body: plan.campaign };
  return null;
}

const LOOKUP_VI: Readonly<Record<string, string>> = {
  [OutboundAction.MessageTemplate]: "Chạy thật: đọc hết /welcome_message_flows của trang (Page token), có mẫu tên đúng SKU thì dùng lại, chưa có mới tạo.",
  [OutboundAction.Campaign]: "Chạy thật: đọc hết /campaigns của tài khoản (kể cả ARCHIVED, DELETED), có camp đúng tên thì dùng lại, chỉ còn bản lưu trữ/xoá thì dừng, chưa có mới tạo.",
};

/** `04_launch/dry_run_<YYYYMMDD_HHmmss>_ads_NN.json` (+07:00) with the steps and the requests a real run would send. */
export function adDryRunFile(input: AdDryRunInput): AdDryRunResult {
  const sku = checkSku(input.sku, input.sku_pattern);
  if (typeof sku !== "string") return sku;
  if (!Number.isInteger(input.run) || input.run < RUN_MIN || input.run > RUN_MAX) {
    return fail("ADS_STEP_RUN_MISSING", `Lượt task ads "${text(input.run)}" không hợp lệ (${RUN_MIN}..${RUN_MAX}).`, "Báo người phụ trách kỹ thuật: meta_ads phải gửi run (lượt NN của task ads).");
  }
  const nowMs = Date.parse(input.now);
  if (Number.isNaN(nowMs)) {
    return fail("ADS_TIME_INVALID", `Thời điểm "${input.now}" không đọc được.`, "Báo người phụ trách kỹ thuật: bên gọi phải gửi giờ ISO 8601.");
  }
  const unknown = input.steps.find((step) => !STEP_ACTIONS.includes(text(step.action)));
  if (unknown) {
    return fail("ADS_STEP_ACTION_INVALID", `"${text(unknown.action)}" không phải bước của camp.`, `Dùng một trong: ${STEP_ACTIONS.join(", ")}.`);
  }
  const { plan } = input;
  if (!isObject(plan) || text(plan.page_id) === "" || text(plan.ad_account) === "") {
    return fail("ADS_PLAN_INVALID", "Thiếu tham số camp (kết quả /logic/ad-plan) để ghi file chạy thử.", "Báo người phụ trách kỹ thuật: meta_ads phải gửi nguyên kết quả /logic/ad-plan.");
  }
  const local = toScheduleIso(nowMs);
  const stamp = `${local.slice(0, 10).replace(/-/g, "")}_${local.slice(11, 19).replace(/:/g, "")}`;
  const run = String(input.run).padStart(PAD, "0");
  return {
    ok: true,
    path: `${DRY_RUN_DIR}/${DRY_RUN_PREFIX}${stamp}${DRY_RUN_ADS_SUFFIX}${run}.json`,
    content: {
      dry_run: true,
      note_vi:
        "Chạy thử (meta_dry_run = true): không tra, không gửi gì lên Meta. Đây là các bước camp và tham số một lượt chạy thật sẽ gửi. Mẫu tin nhắn đi bằng Page token qua meta_page_post, camp bằng credential meta_system_user; token không ghi ở đây.",
      created_at: local,
      sku,
      fanpage: input.fanpage,
      run_no: input.run,
      ad_account: plan.ad_account,
      page_id: plan.page_id,
      object_story_id: isObject(plan.creative) ? (plan.creative.object_story_id ?? null) : null,
      names: plan.names,
      budget_vnd: plan.budget_vnd,
      steps: input.steps.map((step) => ({
        action: step.action,
        key: step.key,
        decision: step.decision,
        name: step.name,
        external_id: step.external_id ?? null,
        lookup_vi: LOOKUP_VI[step.action] ?? null,
        request: requestOf(step.action, plan),
      })),
      plan: { message_template: plan.message_template, campaign: plan.campaign, adset: plan.adset, creative: plan.creative, ad: plan.ad },
    },
  };
}
