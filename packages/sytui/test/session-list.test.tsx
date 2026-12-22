import { describe, expect, test } from "vitest";
import { testSessionList } from "./fixtures/session-list.tsx";

describe("session list", () => {
  test("routes keyboard and pointer input with disabled actions", async () => {
    await expect(testSessionList()).resolves.toBeUndefined();
  });
});
