import { createActionRegistry } from "@sytui/jsx";
import { describe, expect, it } from "vitest";
import { Pagination } from "../src/index.ts";
import { nodeForCommand, projectUi } from "./helpers.ts";

describe("@sytui/ui pagination", () => {
  it("routes page keys, preserves pointer actions, and disables boundary controls", async () => {
    const registry = createActionRegistry();
    for (const commandId of [
      "pagination.first",
      "pagination.last",
      "pagination.next",
      "pagination.previous",
    ]) {
      expect(registry.register(commandId, () => undefined)).toMatchObject({ ok: true });
    }

    const middle = projectUi(Pagination({ page: 3, pageCount: 5, columns: 80 }));
    const previous = nodeForCommand(middle, "pagination.previous");
    const next = nodeForCommand(middle, "pagination.next");
    await expect(
      registry.dispatch(middle, next.id, { kind: "keyboard", key: "PageDown" }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "pagination.next" } });
    await expect(
      registry.dispatch(middle, previous.id, { kind: "keyboard", key: "PageUp" }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "pagination.previous" } });
    await expect(
      registry.dispatch(middle, previous.id, { kind: "keyboard", key: "PageDown" }),
    ).resolves.toMatchObject({ ok: false });
    await expect(
      registry.dispatch(middle, next.id, { kind: "keyboard", key: "PageUp" }),
    ).resolves.toMatchObject({ ok: false });
    await expect(
      registry.dispatch(middle, next.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "pagination.next" } });
    await expect(
      registry.dispatch(middle, previous.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "pagination.previous" } });

    const firstPage = projectUi(Pagination({ page: 1, pageCount: 5, columns: 80 }));
    await expect(
      registry.dispatch(firstPage, nodeForCommand(firstPage, "pagination.previous").id, {
        kind: "keyboard",
        key: "PageUp",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "action-disabled" } });
    await expect(
      registry.dispatch(firstPage, nodeForCommand(firstPage, "pagination.first").id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "action-disabled" } });

    const lastPage = projectUi(Pagination({ page: 5, pageCount: 5, columns: 80 }));
    await expect(
      registry.dispatch(lastPage, nodeForCommand(lastPage, "pagination.next").id, {
        kind: "keyboard",
        key: "PageDown",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "action-disabled" } });
    await expect(
      registry.dispatch(lastPage, nodeForCommand(lastPage, "pagination.last").id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "action-disabled" } });
  });
});
