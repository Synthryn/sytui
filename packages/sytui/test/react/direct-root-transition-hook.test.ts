import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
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

it("roots released in the order they opened leave nothing chained", () => {
  const before = internals.S;
  const outer = vi.fn<(transition: object, returnValue: unknown) => void>();
  internals.S = outer;
  const first = createHarness();
  const second = createHarness();
  first.root.release();
  expect(internals.S).not.toBe(outer);
  const chained = internals.S as (transition: object, returnValue: unknown) => void;
  chained({}, undefined);
  expect(outer).toHaveBeenCalledTimes(1);
  second.root.release();
  expect(internals.S).toBe(outer);
  internals.S = before;
});
