import { describe, expect, it } from "vitest";
import { PathErrorCode, PathGuardError } from "../src/files/paths.js";
import { ApiError, ErrorCode, HttpStatus, toApiError } from "../src/http/errors.js";

const SNAKE_CASE = /^[A-Z][A-Z0-9_]*$/;

describe("ErrorCode", () => {
  it("only contains SNAKE_CASE codes", () => {
    for (const code of Object.values(ErrorCode)) {
      expect(code).toMatch(SNAKE_CASE);
    }
  });
});

describe("toApiError", () => {
  it("passes an ApiError through unchanged", () => {
    const error = new ApiError(HttpStatus.NotFound, ErrorCode.NotFound, "không có", "kiểm lại");
    expect(toApiError(error)).toBe(error);
  });

  it("maps PATH_INVALID to 400 and SKU_INVALID to 422", () => {
    const pathError = toApiError(new PathGuardError(PathErrorCode.PathInvalid, "sai đường dẫn", "sửa đường dẫn"));
    expect(pathError.status).toBe(400);
    expect(pathError.code).toBe("PATH_INVALID");
    expect(pathError.message_vi).toBe("sai đường dẫn");

    const skuError = toApiError(new PathGuardError(PathErrorCode.SkuInvalid, "sai SKU", "sửa SKU"));
    expect(skuError.status).toBe(422);
    expect(skuError.code).toBe("SKU_INVALID");
  });

  it("maps anything else to a Vietnamese 500 INTERNAL_ERROR without leaking the cause", () => {
    const error = toApiError(new Error("ECONNRESET secret-ish detail"));
    expect(error.status).toBe(500);
    expect(error.code).toBe("INTERNAL_ERROR");
    expect(error.message_vi).not.toContain("secret-ish");
    expect(error.action_vi.length).toBeGreaterThan(0);
  });

  it("serializes to the contract shape", () => {
    const error = new ApiError(HttpStatus.Unauthorized, ErrorCode.Unauthorized, "thiếu secret", "thêm header");
    expect(error.toBody()).toEqual({
      error: { code: "UNAUTHORIZED", message_vi: "thiếu secret", action_vi: "thêm header" },
    });
  });
});
