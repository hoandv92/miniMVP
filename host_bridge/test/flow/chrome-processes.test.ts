import { describe, expect, it } from "vitest";
import {
  CONTAMINATING_FLAGS,
  findContaminatedChromePids,
  findProfileBrowserPids,
  parseCimProcessJson,
} from "../../src/flow/browser/processes.js";

const PROFILE = "D:\\camflow\\flow\\chrome profile";
const EXE = '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"';
const OURS = `"--user-data-dir=${PROFILE}"`;

const proc = (pid: number, commandLine: string | null) => ({ pid, commandLine });

describe("findContaminatedChromePids", () => {
  it("targets our profile when it carries a Playwright automation flag", () => {
    const processes = [proc(10, `${EXE} --enable-automation ${OURS} --remote-debugging-pipe about:blank`)];
    expect(findContaminatedChromePids(processes, PROFILE)).toEqual([10]);
  });

  it.each([...CONTAMINATING_FLAGS])("detects contaminating flag %s", (flag) => {
    expect(findContaminatedChromePids([proc(11, `${EXE} ${OURS} ${flag}`)], PROFILE)).toEqual([11]);
  });

  it("detects CDPScreenshotNewSurface inside a combined --enable-features list", () => {
    const line = `${EXE} ${OURS} --enable-features=Foo,CDPScreenshotNewSurface,Bar`;
    expect(findContaminatedChromePids([proc(12, line)], PROFILE)).toEqual([12]);
  });

  it("leaves a clean Chrome on our profile alone", () => {
    const line = `${EXE} ${OURS} --remote-debugging-port=9333 --no-first-run --no-default-browser-check`;
    expect(findContaminatedChromePids([proc(13, line)], PROFILE)).toEqual([]);
  });

  it("never touches Chrome windows using another profile or the default profile", () => {
    const processes = [
      proc(20, `${EXE} --enable-automation "--user-data-dir=C:\\other" --no-sandbox`),
      proc(21, `${EXE} --enable-automation --no-sandbox`),
      proc(22, `${EXE} --enable-automation "--user-data-dir=${PROFILE}2"`),
      proc(23, `${EXE} --enable-automation "--user-data-dir=D:\\camflow\\flow"`),
    ];
    expect(findContaminatedChromePids(processes, PROFILE)).toEqual([]);
  });

  it("matches the profile path case-insensitively, with a trailing slash or quoted value", () => {
    const processes = [
      proc(30, `${EXE} --no-sandbox "--user-data-dir=${PROFILE.toUpperCase()}\\"`),
      proc(31, `${EXE} --no-sandbox --user-data-dir="${PROFILE}"`),
    ];
    expect(findContaminatedChromePids(processes, PROFILE)).toEqual([30, 31]);
  });

  it("skips Chrome child processes (--type=...) since killing the browser tree covers them", () => {
    const line = `${EXE} --type=renderer ${OURS} --enable-automation`;
    expect(findContaminatedChromePids([proc(40, line)], PROFILE)).toEqual([]);
  });

  it("skips processes whose command line could not be read", () => {
    expect(findContaminatedChromePids([proc(50, null), proc(51, "")], PROFILE)).toEqual([]);
  });

  it("does not treat a flag-like substring as the flag", () => {
    const line = `${EXE} ${OURS} --no-sandboxing-please`;
    expect(findContaminatedChromePids([proc(60, line)], PROFILE)).toEqual([]);
  });
});

describe("parseCimProcessJson", () => {
  it("reads a single object, an array and empty output", () => {
    expect(parseCimProcessJson('{"ProcessId":1,"CommandLine":"chrome.exe"}')).toEqual([
      { pid: 1, commandLine: "chrome.exe" },
    ]);
    expect(parseCimProcessJson('[{"ProcessId":1,"CommandLine":null},{"ProcessId":2,"CommandLine":"x"}]')).toEqual([
      { pid: 1, commandLine: null },
      { pid: 2, commandLine: "x" },
    ]);
    expect(parseCimProcessJson("")).toEqual([]);
    expect(parseCimProcessJson("  \r\n")).toEqual([]);
  });

  it("drops entries without a numeric pid", () => {
    expect(parseCimProcessJson('[{"ProcessId":"x","CommandLine":"a"},{"CommandLine":"b"}]')).toEqual([]);
  });
});

describe("findProfileBrowserPids", () => {
  it("returns the browser process of our profile, clean or not, and never helpers or other profiles", () => {
    const processes = [
      proc(30, `${EXE} ${OURS} --remote-debugging-port=9555 --no-first-run --no-default-browser-check`),
      proc(31, `${EXE} --type=renderer ${OURS}`),
      proc(32, `${EXE} "--user-data-dir=C:\\other" --remote-debugging-port=9229`),
      proc(33, `${EXE} --no-first-run`),
      proc(34, null),
      proc(35, `${EXE} "--user-data-dir=${PROFILE}2"`),
    ];
    expect(findProfileBrowserPids(processes, PROFILE)).toEqual([30]);
  });
});
