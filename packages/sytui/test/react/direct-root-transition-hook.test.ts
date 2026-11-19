import { createRequire } from "node:module";
import { expect, it } from "vitest";
import { createHarness } from "./direct-helpers.ts";

const { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: internals } =
  createRequire(import.meta.url)("react") as {
    readonly __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { S: unknown };
  };

it("a released root unlinks the transition hook its reconciler chained onto React", () => {
  const before = internals.S;
  const first = createHarness();
  const second = createHarness();
  expect(internals.S).not.toBe(before);
  second.root.release();
  first.root.release();
  expect(internals.S).toBe(before);
});

it("a root released out of order leaves the newer hook chained", () => {
  const first = createHarness();
  const second = createHarness();
  const chained = internals.S;
  first.root.release();
  expect(internals.S).toBe(chained);
  second.root.release();
});
