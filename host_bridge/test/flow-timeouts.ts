/**
 * Time budgets of the Flow tests. They use real timers and real disk I/O, so on a busy machine a correct test can take
 * several times longer than usual; vitest's defaults (5000 ms per test, 1000 ms for vi.waitFor) then fail it with no
 * assertion being wrong.
 */
export const FLOW_TEST_TIMEOUT_MS = 30_000;
export const FLOW_WAIT_TIMEOUT_MS = 20_000;
