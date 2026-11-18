import { describe, expect, it } from "vitest";
import {
  buildChromeArgs,
  CLEAN_CHROME_FLAG_NAMES,
  chromeCandidates,
  FORBIDDEN_CDP_PORT,
  findChrome,
} from "../../src/flow/browser/chrome-path.js";
import { FlowBrowserError, FlowBrowserErrorCode } from "../../src/flow/browser/errors.js";

const PROGRAM_FILES = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PROGRAM_FILES_X86 = "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe";
const LOCAL_APP_DATA = "C:\\Users\\someone\\AppData\\Local";
const LOCAL_CHROME = `${LOCAL_APP_DATA}\\Google\\Chrome\\Application\\chrome.exe`;
const PROFILE = "D:\\camflow\\flow\\chrome-profile";

function expectFlowError(fn: () => unknown, code: FlowBrowserErrorCode): FlowBrowserError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(FlowBrowserError);
    const flowError = error as FlowBrowserError;
    expect(flowError.code).toBe(code);
    expect(flowError.message_vi.length).toBeGreaterThan(0);
    expect(flowError.action_vi.length).toBeGreaterThan(0);
    return flowError;
  }
  throw new Error("expected a FlowBrowserError");
}

describe("chromeCandidates", () => {
  it("lists the three Windows locations in spec order", () => {
    expect(chromeCandidates({ LOCALAPPDATA: LOCAL_APP_DATA })).toEqual([PROGRAM_FILES, PROGRAM_FILES_X86, LOCAL_CHROME]);
  });

  it("skips the per-user location when LOCALAPPDATA is unset", () => {
    expect(chromeCandidates({})).toEqual([PROGRAM_FILES, PROGRAM_FILES_X86]);
  });

  it("follows ProgramFiles overrides from the environment", () => {
    const candidates = chromeCandidates({ ProgramFiles: "E:\\Apps", "ProgramFiles(x86)": "E:\\Apps32" });
    expect(candidates).toEqual([
      "E:\\Apps\\Google\\Chrome\\Application\\chrome.exe",
      "E:\\Apps32\\Google\\Chrome\\Application\\chrome.exe",
    ]);
  });
});

describe("findChrome", () => {
  it("returns the first existing candidate and checks them in order", () => {
    const checked: string[] = [];
    const found = findChrome({ LOCALAPPDATA: LOCAL_APP_DATA }, (path) => {
      checked.push(path);
      return path === PROGRAM_FILES_X86 || path === LOCAL_CHROME;
    });
    expect(found).toBe(PROGRAM_FILES_X86);
    expect(checked).toEqual([PROGRAM_FILES, PROGRAM_FILES_X86]);
  });

  it("prefers Program Files when every location exists", () => {
    expect(findChrome({ LOCALAPPDATA: LOCAL_APP_DATA }, () => true)).toBe(PROGRAM_FILES);
  });

  it("falls back to the per-user install", () => {
    expect(findChrome({ LOCALAPPDATA: LOCAL_APP_DATA }, (path) => path === LOCAL_CHROME)).toBe(LOCAL_CHROME);
  });

  it("throws CHROME_NOT_FOUND in Vietnamese listing the searched paths", () => {
    const error = expectFlowError(
      () => findChrome({ LOCALAPPDATA: LOCAL_APP_DATA }, () => false),
      FlowBrowserErrorCode.ChromeNotFound,
    );
    expect(error.message_vi).toContain(PROGRAM_FILES);
    expect(error.message_vi).toContain(LOCAL_CHROME);
  });
});

describe("buildChromeArgs", () => {
  it("emits exactly the four clean flags from the spec", () => {
    const args = buildChromeArgs({ profileDir: PROFILE, cdpPort: 9333 });
    expect(args).toEqual([
      `--user-data-dir=${PROFILE}`,
      "--remote-debugging-port=9333",
      "--no-first-run",
      "--no-default-browser-check",
    ]);
    expect(args.filter((arg) => arg.startsWith("--")).map((arg) => arg.split("=")[0])).toEqual([
      ...CLEAN_CHROME_FLAG_NAMES,
    ]);
  });

  it("adds the start URL as a plain positional argument, not a flag", () => {
    const args = buildChromeArgs({ profileDir: PROFILE, cdpPort: 9333, url: "https://flow.google.com/" });
    expect(args).toHaveLength(5);
    expect(args.filter((arg) => arg.startsWith("--"))).toHaveLength(4);
    expect(args[4]).toBe("https://flow.google.com/");
  });

  it("refuses the Node debugger port 9229 (trap B5)", () => {
    expect(FORBIDDEN_CDP_PORT).toBe(9229);
    const error = expectFlowError(
      () => buildChromeArgs({ profileDir: PROFILE, cdpPort: 9229 }),
      FlowBrowserErrorCode.CdpPortInvalid,
    );
    expect(error.action_vi).toContain("CHROME_CDP_PORT");
  });

  it.each([0, -1, 65536, 9333.5, Number.NaN])("refuses invalid port %s", (port) => {
    expectFlowError(() => buildChromeArgs({ profileDir: PROFILE, cdpPort: port }), FlowBrowserErrorCode.CdpPortInvalid);
  });

  it("refuses a relative or empty profile dir", () => {
    expectFlowError(
      () => buildChromeArgs({ profileDir: "chrome-profile", cdpPort: 9333 }),
      FlowBrowserErrorCode.ProfileDirInvalid,
    );
    expectFlowError(() => buildChromeArgs({ profileDir: "", cdpPort: 9333 }), FlowBrowserErrorCode.ProfileDirInvalid);
  });
});
