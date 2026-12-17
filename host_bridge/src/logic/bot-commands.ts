/**
 * Bot command suggestions (MNU-11, docs/contracts/telegram.md "Gợi ý lệnh"): what Telegram lists when Bắp Đại Ca types `/`.
 * Only commands that really run: `/menu` (menu route) and every command `routeCommand` handles. Commands that only answer
 * "not supported yet" (today, relaunch, addpage, pause, resume) stay out. Pure data, checked by tests against
 * `routeCommand` and the Bot API limits.
 */

/** One entry of `setMyCommands.commands` (Bot API BotCommand). */
export interface BotCommand {
  /** Command name without the slash. */
  command: string;
  /** Vietnamese description with the syntax of the command. */
  description: string;
}

/** Bot API limits of `setMyCommands` (checked 2026-12-16, Bot API 10.5). */
export const BOT_COMMAND_NAME_PATTERN = /^[a-z0-9_]{1,32}$/;
export const BOT_COMMAND_DESCRIPTION_MAX = 256;
export const BOT_COMMANDS_MAX = 100;

/** Opens the persistent menu keyboard; handled by the menu route, not by `routeCommand`. */
export const MENU_COMMAND = "menu";

export const BOT_COMMANDS: readonly BotCommand[] = [
  { command: MENU_COMMAND, description: "Mở bàn phím menu: /menu" },
  { command: "status", description: "Xem việc của một SKU: /status SKU" },
  { command: "intake", description: "Nhập SKU mới từ inbox: /intake SKU" },
  { command: "images", description: "Bộ ảnh mới: /images SKU [ý tưởng]" },
  { command: "write", description: "Bài mới: /write SKU [ý tưởng]" },
  { command: "post", description: "Đăng bài lên fanpage: /post SKU [fanpage]" },
  { command: "ads", description: "Quảng cáo một bài đã đăng: /ads SKU" },
  { command: "prompt", description: "Xem prompt ảnh của bộ mới nhất: /prompt SKU [số ảnh]" },
  { command: "video", description: "Tìm lại video rồi hỏi giờ đăng: /video SKU" },
  { command: "retry", description: "Chạy lại việc đang kẹt: /retry SKU [images|write|post|ads] [NN]" },
  { command: "resume_flow", description: "Mở lại module Flow sau khi cầu dao ngắt: /resume_flow" },
  { command: "login_flow", description: "Mở Chrome để đăng nhập Google Flow: /login_flow" },
  { command: "win", description: "Đánh dấu SKU thắng: /win SKU" },
  { command: "fail", description: "Đánh dấu SKU fail: /fail SKU <lý do>" },
  { command: "testing", description: "Đưa SKU về đang test: /testing SKU" },
  { command: "cancel", description: "Huỷ một task chưa xong (hỏi lại trước): /cancel SKU <images|write|post|ads> NN" },
];
