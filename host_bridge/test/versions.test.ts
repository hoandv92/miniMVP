import { describe, expect, it } from "vitest";
import { PathErrorCode, PathGuardError } from "../src/files/paths.js";
import {
  APPROVED_FOLDER,
  CONTENT_DIR,
  IMAGES_DIR,
  approvedDir,
  imageRoundDir,
  imageSetDir,
  isValidVersion,
  isVersionFolderName,
  postDir,
  versionLabel,
  versionPaths,
} from "../src/files/versions.js";

function guardError(fn: () => unknown): PathGuardError {
  try {
    fn();
  } catch (error) {
    if (error instanceof PathGuardError) return error;
    throw error;
  }
  throw new Error("expected a PathGuardError");
}

describe("versioned image set and post paths (TSK-1, IMG-3, TXT-3)", () => {
  it("set 1 and post 1 are exactly the old folders (no set_01 / post_01)", () => {
    expect(IMAGES_DIR).toBe("02_images");
    expect(CONTENT_DIR).toBe("03_content");
    expect(APPROVED_FOLDER).toBe("approved");
    expect(imageSetDir()).toBe("02_images");
    expect(imageSetDir(1)).toBe("02_images");
    expect(imageRoundDir(1, 3)).toBe("02_images/round_3");
    expect(approvedDir(1)).toBe("02_images/approved");
    expect(postDir()).toBe("03_content");
    expect(postDir(1)).toBe("03_content");
  });

  it("set and post NN >= 02 live in a two-digit subfolder", () => {
    expect(imageSetDir(2)).toBe("02_images/set_02");
    expect(imageRoundDir(2, 1)).toBe("02_images/set_02/round_1");
    expect(approvedDir(2)).toBe("02_images/set_02/approved");
    expect(imageSetDir(10)).toBe("02_images/set_10");
    expect(imageSetDir(99)).toBe("02_images/set_99");
    expect(postDir(2)).toBe("03_content/post_02");
    expect(postDir(37)).toBe("03_content/post_37");
  });

  it("labels runs with two digits", () => {
    expect(versionLabel(1)).toBe("01");
    expect(versionLabel(7)).toBe("07");
    expect(versionLabel(99)).toBe("99");
  });

  it("accepts only whole numbers 1..99", () => {
    for (const good of [1, 2, 50, 99]) expect(isValidVersion(good)).toBe(true);
    for (const bad of [0, -1, 100, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "2", null, undefined, true]) expect(isValidVersion(bad)).toBe(false);
  });

  it("refuses a bad set, post or round with a Vietnamese PATH_INVALID", () => {
    for (const bad of [0, 100, 2.5, -3]) {
      const setError = guardError(() => imageSetDir(bad));
      expect(setError.code).toBe(PathErrorCode.PathInvalid);
      expect(setError.message_vi).toContain("bộ ảnh");
      const postError = guardError(() => postDir(bad));
      expect(postError.code).toBe(PathErrorCode.PathInvalid);
      expect(postError.message_vi).toContain("bài");
    }
    expect(guardError(() => imageRoundDir(2, 0)).code).toBe(PathErrorCode.PathInvalid);
    expect(guardError(() => imageRoundDir(2, 1.5)).code).toBe(PathErrorCode.PathInvalid);
    expect(guardError(() => approvedDir(100)).code).toBe(PathErrorCode.PathInvalid);
  });

  it("recognises version folder names (so a fanpage folder cannot take one)", () => {
    expect(isVersionFolderName("set_02")).toBe(true);
    expect(isVersionFolderName("post_02")).toBe(true);
    expect(isVersionFolderName("post_99")).toBe(true);
    expect(isVersionFolderName("post_2")).toBe(false);
    expect(isVersionFolderName("post_002")).toBe(false);
    expect(isVersionFolderName("golden_home")).toBe(false);
    expect(isVersionFolderName("round_2")).toBe(false);
  });

  it("gives the folders of one set and one post (defaults 01)", () => {
    expect(versionPaths({})).toEqual({ set: 1, post: 1, images_dir: "02_images", approved_dir: "02_images/approved", content_dir: "03_content" });
    expect(versionPaths({ set: 3, post: 2 })).toEqual({
      set: 3,
      post: 2,
      images_dir: "02_images/set_03",
      approved_dir: "02_images/set_03/approved",
      content_dir: "03_content/post_02",
    });
  });
});
