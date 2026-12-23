/**
 * @jest-environment node
 */
// SA-1 (security audit 2026-12-23): a send that never answers is given up on.
import { withDeadline } from "../deadline";

describe("withDeadline", () => {
  it("passes a result or an error through", async () => {
    await expect(withDeadline(Promise.resolve(7), 1000, "x")).resolves.toBe(7);
    await expect(withDeadline(Promise.reject(new Error("no")), 1000, "x")).rejects.toThrow("no");
  });

  it("rejects once the time is up", async () => {
    await expect(withDeadline(new Promise(() => {}), 20, "push")).rejects.toThrow("push timed out after 20 ms");
  });
});
