import { describe, expect, test } from "vitest";
import { testSessionList } from "./fixtures/migration-guide.tsx";

describe("migration guide examples", () => {
  test("routes keyboard and pointer input with disabled actions", async () => {
    await expect(testSessionList()).resolves.toBeUndefined();
  });
});
