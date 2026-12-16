import { configDefaults, defineConfig } from "vitest/config";
import { FLOW_TEST_TIMEOUT_MS } from "./test/flow-timeouts.js";

const FLOW_TESTS = "test/flow/**/*.test.ts";

export default defineConfig({
  test: {
    projects: [
      { extends: true, test: { name: "flow", include: [FLOW_TESTS], testTimeout: FLOW_TEST_TIMEOUT_MS, hookTimeout: FLOW_TEST_TIMEOUT_MS } },
      { extends: true, test: { name: "unit", exclude: [...configDefaults.exclude, FLOW_TESTS] } },
    ],
  },
});
