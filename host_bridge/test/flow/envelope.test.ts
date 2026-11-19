import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type Frame, parseEnvelope, XSSI_PREFIX } from "../../src/flow/network/envelope.js";

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../fixtures/batchexecute/${name}`, import.meta.url)), "utf8");
}

/** Builds one `wrb.fr` frame the way batchexecute serialises it: payload double-encoded as a JSON string. */
function frameLine(rpcid: string, payload: unknown): string {
  return JSON.stringify([["wrb.fr", rpcid, JSON.stringify(payload), null, null, null, "generic"]]);
}

function rpcids(frames: Frame[]): string[] {
  return frames.map((frame) => frame.rpcid);
}

describe("parseEnvelope: line walking", () => {
  it("strips the anti-XSSI prefix and skips interleaved length lines", () => {
    const frames = parseEnvelope(fixture("image-result.txt"));

    expect(rpcids(frames)).toEqual(["ogiZ0b"]);
    const [frame] = frames;
    expect(frame?.payloadParsed).toBe(true);
    expect(frame?.error).toBeUndefined();
    expect(Array.isArray(frame?.payload)).toBe(true);
  });

  it("decodes a nested JSON-string payload into structured data", () => {
    const [frame] = parseEnvelope(fixture("upload-result.txt"));

    expect(frame?.rpcid).toBe("maseQ");
    expect(frame?.payloadParsed).toBe(true);
    expect(frame?.payload).toEqual([["00000000-0000-4000-8000-0000000000a1", "synthetic-upload.png"]]);
  });

  it("parses a body without the prefix", () => {
    const body = ["12", frameLine("maseQ", ["id-1"]), "8", frameLine("ogiZ0b", ["id-2"])].join("\n");

    const frames = parseEnvelope(body);

    expect(rpcids(frames)).toEqual(["maseQ", "ogiZ0b"]);
    expect(frames.map((frame) => frame.payload)).toEqual([["id-1"], ["id-2"]]);
  });

  it("parses a body with the prefix on the same line as the first chunk", () => {
    const frames = parseEnvelope(`${XSSI_PREFIX}${frameLine("maseQ", ["id-1"])}`);

    expect(rpcids(frames)).toEqual(["maseQ"]);
  });

  it("accepts CRLF line endings and leading whitespace before the prefix", () => {
    const body = `﻿  ${XSSI_PREFIX}\r\n\r\n42\r\n${frameLine("maseQ", ["id-1"])}\r\n`;

    expect(rpcids(parseEnvelope(body))).toEqual(["maseQ"]);
  });

  it("returns every frame across many lines in document order and ignores unparsable lines", () => {
    const frames = parseEnvelope(fixture("multi-line.txt"));

    expect(rpcids(frames)).toEqual(["as29s", "maseQ", "ogiZ0b", "ogiZ0b"]);
    expect(frames[0]?.error?.code).toBe(5);
    expect(frames.slice(1).every((frame) => frame.error === undefined)).toBe(true);
  });

  it("returns several frames that share one line", () => {
    const line = JSON.stringify([
      ["wrb.fr", "maseQ", JSON.stringify(["a"]), null, null, null, "generic"],
      ["wrb.fr", "ogiZ0b", JSON.stringify(["b"]), null, null, null, "generic"],
      ["di", 42],
      ["af.httprm", 41, "-1234567890", 7],
    ]);

    const frames = parseEnvelope(`${XSSI_PREFIX}\n\n99\n${line}\n`);

    expect(rpcids(frames)).toEqual(["maseQ", "ogiZ0b"]);
  });

  it("finds a frame nested deeper than the top-level array", () => {
    const line = JSON.stringify([[[["wrb.fr", "maseQ", JSON.stringify([1]), null, null, null, "generic"]]]]);

    expect(rpcids(parseEnvelope(line))).toEqual(["maseQ"]);
  });
});

describe("parseEnvelope: payload decoding", () => {
  it("keeps a broken payload as the raw string and flags it", () => {
    const [frame] = parseEnvelope(fixture("broken-payload.txt"));

    expect(frame?.rpcid).toBe("ogiZ0b");
    expect(frame?.payloadParsed).toBe(false);
    expect(frame?.payload).toBe('[["00000000-0000-4000-8000-0000000000b1",');
    expect(frame?.error).toBeUndefined();
  });

  it("treats a null payload without an error block as an empty, non-error frame", () => {
    const line = JSON.stringify([["wrb.fr", "as29s", null, null, null, null, "generic"]]);

    const [frame] = parseEnvelope(line);

    expect(frame).toEqual({ rpcid: "as29s", payload: null, payloadParsed: true });
  });

  it("does not treat a non-string rpcid as a frame", () => {
    const line = JSON.stringify([["wrb.fr", 7, "[]"], ["wrb.fr"]]);

    expect(parseEnvelope(line)).toEqual([]);
  });
});

describe("parseEnvelope: error frames", () => {
  it("extracts code, ErrorInfo strings and the raw block from an unusual-activity error", () => {
    const [frame] = parseEnvelope(fixture("error-unusual-activity.txt"));

    expect(frame?.rpcid).toBe("ogiZ0b");
    expect(frame?.payload).toBeNull();
    expect(frame?.error?.code).toBe(3);
    expect(frame?.error?.reasons).toEqual([
      "PUBLIC_ERROR_UNUSUAL_ACTIVITY",
      "synthetic.example.invalid",
      "detail",
      "We noticed some unusual activity",
    ]);
    expect(frame?.error?.raw).toEqual([
      3,
      null,
      [
        [
          "type.googleapis.com/google.rpc.ErrorInfo",
          [
            "PUBLIC_ERROR_UNUSUAL_ACTIVITY",
            "synthetic.example.invalid",
            [["detail", "We noticed some unusual activity"]],
          ],
        ],
      ],
    ]);
  });

  it("collects known reason codes outside ErrorInfo and ignores other free text", () => {
    const [frame] = parseEnvelope(fixture("error-quota.txt"));

    expect(frame?.error?.code).toBe(8);
    expect(frame?.error?.reasons).toEqual(["PUBLIC_ERROR_USER_REQUESTS_THROTTLED", "RESOURCE_EXHAUSTED"]);
    expect(frame?.error?.reasons).not.toContain("Synthetic quota message");
  });

  it.each([
    "PUBLIC_ERROR_SOMETHING_NEW",
    "RESOURCE_EXHAUSTED",
    "UNAUTHENTICATED",
    "PERMISSION_DENIED",
    "SAFETY_FILTER_TRIGGERED",
    "RAI_FILTERED",
  ])("recognises the reason code %s anywhere in the error block", (reason) => {
    const line = JSON.stringify([["wrb.fr", "ogiZ0b", null, null, null, [3, null, [[["nested", reason]]]]]]);

    const [frame] = parseEnvelope(line);

    expect(frame?.error?.reasons).toEqual([reason]);
  });

  it("does not match reason codes that only appear as part of a longer sentence", () => {
    const line = JSON.stringify([["wrb.fr", "ogiZ0b", null, null, null, [3, "caller is UNAUTHENTICATED today"]]]);

    expect(parseEnvelope(line)[0]?.error?.reasons).toEqual([]);
  });

  it("deduplicates reasons while keeping first-seen order", () => {
    const block = [
      3,
      null,
      [["type.googleapis.com/google.rpc.ErrorInfo", ["SAFETY_BLOCKED", "domain.invalid"]]],
      "SAFETY_BLOCKED",
      "RAI_FILTERED",
    ];
    const line = JSON.stringify([["wrb.fr", "ogiZ0b", null, null, null, block]]);

    expect(parseEnvelope(line)[0]?.error?.reasons).toEqual(["SAFETY_BLOCKED", "domain.invalid", "RAI_FILTERED"]);
  });

  it("reports a null code when the first element of the error block is not a number", () => {
    const line = JSON.stringify([["wrb.fr", "ogiZ0b", null, null, null, ["oops", "PERMISSION_DENIED"]]]);

    const [frame] = parseEnvelope(line);

    expect(frame?.error).toEqual({ code: null, reasons: ["PERMISSION_DENIED"], raw: ["oops", "PERMISSION_DENIED"] });
  });

  it("does not mark a frame with a payload as an error even if position 5 is an array", () => {
    const line = JSON.stringify([["wrb.fr", "ogiZ0b", JSON.stringify([1]), null, null, [3]]]);

    expect(parseEnvelope(line)[0]?.error).toBeUndefined();
  });
});

describe("parseEnvelope: whole-body fallback", () => {
  it("parses a pretty-printed multi-line array when no single line yields a frame", () => {
    const pretty = JSON.stringify(
      [
        ["wrb.fr", "maseQ", JSON.stringify(["id-1"]), null, null, null, "generic"],
        ["wrb.fr", "ogiZ0b", null, null, null, [8, null, ["RESOURCE_EXHAUSTED"]]],
      ],
      null,
      2,
    );

    const frames = parseEnvelope(`${XSSI_PREFIX}\n${pretty}\n`);

    expect(rpcids(frames)).toEqual(["maseQ", "ogiZ0b"]);
    expect(frames[1]?.error?.reasons).toEqual(["RESOURCE_EXHAUSTED"]);
  });

  it("is not used when at least one line already produced a frame", () => {
    const body = `${XSSI_PREFIX}\n${frameLine("maseQ", ["id-1"])}\n`;

    expect(parseEnvelope(body)).toHaveLength(1);
  });
});

describe("parseEnvelope: robustness", () => {
  it.each([
    ["empty string", ""],
    ["prefix only", XSSI_PREFIX],
    ["plain text", "<html>Service unavailable</html>"],
    ["broken JSON", `${XSSI_PREFIX}\n12\n[["wrb.fr","maseQ",`],
    ["arrays without frames", '[["di",12],["af.httprm",11,"x",3]]'],
    ["a JSON object", '{"wrb.fr":"maseQ"}'],
  ])("returns [] for %s", (_label, body) => {
    expect(parseEnvelope(body)).toEqual([]);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a number", 42],
    ["an object", { body: "x" }],
    ["an array", [["wrb.fr", "maseQ", "[]"]]],
  ])("returns [] for non-string input: %s", (_label, body) => {
    expect(parseEnvelope(body as unknown as string)).toEqual([]);
  });

  it("does not throw on extremely deep nesting", () => {
    const depth = 200_000;
    const body = `${"[".repeat(depth)}${"]".repeat(depth)}`;

    expect(() => parseEnvelope(body)).not.toThrow();
    expect(parseEnvelope(body)).toEqual([]);
  });

  it("finds a frame buried under deep nesting without recursion overflow", () => {
    const depth = 5_000;
    const frame = JSON.stringify(["wrb.fr", "maseQ", JSON.stringify(["deep"]), null, null, null, "generic"]);
    const body = `${"[".repeat(depth)}${frame}${"]".repeat(depth)}`;

    expect(rpcids(parseEnvelope(body))).toEqual(["maseQ"]);
  });

  it("handles a very large body with many frames", () => {
    const count = 5_000;
    const lines: string[] = [XSSI_PREFIX, ""];
    for (let index = 0; index < count; index += 1) {
      const line = frameLine("ogiZ0b", [`item-${index}`, "x".repeat(200)]);
      lines.push(String(line.length), line);
    }

    const frames = parseEnvelope(lines.join("\n"));

    expect(frames).toHaveLength(count);
    expect(frames[count - 1]?.payload).toEqual([`item-${count - 1}`, "x".repeat(200)]);
  });
});
