import { describe, expect, it } from "vitest";

import {
  ComboboxController,
  ContextMenuController,
  MenuController,
  resolveInteractionTimingPolicy,
  type MenuSnapshot,
  type ControllerResult,
} from "../../src/controllers/index.ts";
import type { MenuScheduler } from "../../src/controllers/menu-controller.ts";

function value<Value>(result: ControllerResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected controller failure: ${result.error.code}`);
  return result.value;
}

const items = [
  { id: "one", label: "One" },
  { id: "two", label: "Two" },
  { id: "disabled", label: "Disabled", disabled: true },
] as const;

describe("combobox and context-menu controllers", () => {
  it("derives immediate timing only from reduced motion or bandwidth constraints", () => {
    expect(resolveInteractionTimingPolicy({ route: "remote" }).immediate).toBe(false);
    expect(resolveInteractionTimingPolicy({ route: "bandwidth-constrained" }).immediate).toBe(true);
    expect(resolveInteractionTimingPolicy({ reducedMotion: true, route: "local" }).immediate).toBe(
      true,
    );
  });

  it("schedules submenu opens and cancels stale transitions", () => {
    const entries: Array<{
      readonly delayMs: number;
      readonly callback: () => void;
      cancelled: boolean;
    }> = [];
    const scheduler: MenuScheduler = {
      schedule(callback, delayMs) {
        const entry = { callback, delayMs, cancelled: false };
        entries.push(entry);
        return { cancel: () => (entry.cancelled = true) };
      },
    };
    const controller = new MenuController({
      scheduler,
      submenuDelay: 200,
      submenuCloseDelay: 300,
      items: [
        { id: "file", label: "File", submenuDelay: 40, submenuCloseDelay: 60 },
        { id: "edit", label: "Edit" },
      ],
    });

    expect(
      controller.dispatch({ kind: "command", commandId: "menu.submenu.open", itemId: "file" }),
    ).toMatchObject({
      ok: true,
      value: { snapshot: { pendingSubmenuId: "file", submenuOpenId: null } },
    });
    expect(entries[0]?.delayMs).toBe(40);
    expect(
      controller.dispatch({ kind: "command", commandId: "menu.submenu.open", itemId: "edit" }),
    ).toMatchObject({ ok: true, value: { snapshot: { pendingSubmenuId: "edit" } } });
    expect(entries[0]?.cancelled).toBe(true);
    expect(entries[1]?.delayMs).toBe(200);
    entries[1]?.callback();
    expect(controller.snapshot).toMatchObject({ pendingSubmenuId: null, submenuOpenId: "edit" });

    expect(
      controller.dispatch({ kind: "command", commandId: "menu.submenu.close", itemId: "edit" }),
    ).toMatchObject({ ok: true, value: { snapshot: { pendingSubmenuId: null } } });
    expect(entries[2]?.delayMs).toBe(300);
    entries[2]?.callback();
    expect(controller.snapshot).toMatchObject({ pendingSubmenuId: null, submenuOpenId: null });

    const pointerController = new MenuController({
      scheduler,
      items: [{ id: "file", label: "File" }],
    });
    expect(
      pointerController.dispatch({
        kind: "pointer",
        commandId: "menu.submenu.open",
        gesture: "activate",
        index: 0,
      }),
    ).toMatchObject({ ok: true, value: { snapshot: { pendingSubmenuId: "file" } } });

    const pendingController = new MenuController({
      scheduler,
      items: [{ id: "file", label: "File" }],
    });
    pendingController.dispatch({ kind: "command", commandId: "menu.submenu.open", itemId: "file" });
    const pendingTimer = entries.at(-1);
    pendingController.dispose();
    expect(pendingTimer?.cancelled).toBe(true);
  });

  it("publishes delayed transitions and reports revision changes", () => {
    const entries: Array<{ readonly callback: () => void; cancelled: boolean }> = [];
    const revisions: bigint[] = [];
    const controller = new MenuController({
      scheduler: {
        schedule(callback) {
          const entry = { callback, cancelled: false };
          entries.push(entry);
          return { cancel: () => (entry.cancelled = true) };
        },
      },
      submenuDelay: 40,
      items: [{ id: "file", label: "File" }],
    });
    controller.subscribe((snapshot) => revisions.push(snapshot.revision));

    const opened = controller.dispatch({
      kind: "command",
      commandId: "menu.submenu.open",
      itemId: "file",
    });
    expect(opened).toMatchObject({
      ok: true,
      value: {
        changed: true,
        snapshot: { pendingSubmenuId: "file", submenuOpenId: null, revision: 1n },
      },
    });
    expect(revisions).toEqual([1n]);

    entries[0]?.callback();
    expect(controller.snapshot).toMatchObject({
      pendingSubmenuId: null,
      submenuOpenId: "file",
      revision: 2n,
    });
    expect(revisions).toEqual([1n, 2n]);

    const closed = controller.dispatch({
      kind: "command",
      commandId: "menu.submenu.close",
      itemId: "file",
    });
    expect(closed).toMatchObject({
      ok: true,
      value: { changed: true, snapshot: { submenuOpenId: "file", revision: 3n } },
    });
    entries[1]?.callback();
    expect(controller.snapshot).toMatchObject({ submenuOpenId: null, revision: 4n });
  });

  it("publishes delay-only item updates and schedules the updated delays", () => {
    const entries: Array<{ readonly callback: () => void; readonly delayMs: number }> = [];
    const controller = new MenuController({
      scheduler: {
        schedule(callback, delayMs) {
          entries.push({ callback, delayMs });
          return { cancel: () => undefined };
        },
      },
      items: [{ id: "file", label: "File", submenuDelay: 40, submenuCloseDelay: 60 }],
    });

    const updated = controller.setItems([
      { id: "file", label: "File", submenuDelay: 80, submenuCloseDelay: 90 },
    ]);
    expect(value(updated)).toMatchObject({ revision: 1n });
    expect(controller.snapshot).toMatchObject({
      revision: 1n,
      items: [{ id: "file", submenuDelay: 80, submenuCloseDelay: 90 }],
    });

    controller.dispatch({ kind: "command", commandId: "menu.submenu.open", itemId: "file" });
    expect(entries.at(-1)?.delayMs).toBe(80);
    entries.at(-1)?.callback();

    controller.dispatch({ kind: "command", commandId: "menu.submenu.close", itemId: "file" });
    expect(entries.at(-1)?.delayMs).toBe(90);
  });

  it("publishes complete menu snapshots to listeners", () => {
    const entries: Array<{ readonly callback: () => void }> = [];
    const published: MenuSnapshot[] = [];
    const controller = new MenuController({
      scheduler: {
        schedule(callback) {
          entries.push({ callback });
          return { cancel: () => undefined };
        },
      },
      submenuDelay: 40,
      items: [{ id: "file", label: "File" }],
    });
    controller.subscribe((snapshot) => published.push(snapshot));

    controller.dispatch({ kind: "command", commandId: "menu.submenu.open", itemId: "file" });
    expect(published[0]?.pendingSubmenuId).toBe("file");
    expect(published[0]?.submenuOpenId).toBeNull();

    entries[0]?.callback();
    expect(published[1]?.pendingSubmenuId).toBeNull();
    expect(published[1]?.submenuOpenId).toBe("file");
  });

  it("preserves an accepted transition when replacement scheduling fails", () => {
    const entries: Array<{ readonly callback: () => void; cancelled: boolean }> = [];
    let schedule: MenuScheduler["schedule"] = (callback) => {
      const entry = { callback, cancelled: false };
      entries.push(entry);
      return { cancel: () => (entry.cancelled = true) };
    };
    const controller = new MenuController({
      scheduler: {
        schedule: (callback, delayMs) => schedule(callback, delayMs),
      },
      submenuDelay: 40,
      items: [
        { id: "file", label: "File" },
        { id: "edit", label: "Edit" },
      ],
    });

    controller.dispatch({ kind: "command", commandId: "menu.submenu.open", itemId: "file" });
    const accepted = controller.snapshot;
    schedule = () => {
      throw new Error("scheduler unavailable");
    };
    expect(
      controller.dispatch({ kind: "command", commandId: "menu.submenu.open", itemId: "edit" }),
    ).toMatchObject({ ok: false, error: { operation: "menu.submenu.schedule" } });
    expect(controller.snapshot).toMatchObject({
      pendingSubmenuId: "file",
      submenuOpenId: null,
      revision: accepted.revision,
    });
    expect(entries[0]?.cancelled).toBe(false);

    entries[0]?.callback();
    expect(controller.snapshot).toMatchObject({ pendingSubmenuId: null, submenuOpenId: "file" });
  });

  it("keeps repeated immediate submenu commands as no-ops", () => {
    const controller = new MenuController({
      environment: { route: "bandwidth-constrained" },
      items: [{ id: "file", label: "File" }],
    });

    expect(
      controller.dispatch({ kind: "command", commandId: "menu.submenu.open", itemId: "file" }),
    ).toMatchObject({ value: { changed: true, snapshot: { revision: 1n } } });
    expect(
      controller.dispatch({ kind: "command", commandId: "menu.submenu.open", itemId: "file" }),
    ).toMatchObject({ value: { changed: false, snapshot: { revision: 1n } } });
    expect(
      controller.dispatch({ kind: "command", commandId: "menu.submenu.close", itemId: "file" }),
    ).toMatchObject({ value: { changed: true, snapshot: { revision: 2n } } });
    expect(
      controller.dispatch({ kind: "command", commandId: "menu.submenu.close", itemId: "file" }),
    ).toMatchObject({ value: { changed: false, snapshot: { revision: 2n } } });
  });

  it("collapses submenu timing for reduced-motion and remote sessions", () => {
    const delays: number[] = [];
    const scheduler: MenuScheduler = {
      schedule(callback, delayMs) {
        delays.push(delayMs);
        return { cancel: () => undefined };
      },
    };

    for (const policy of [
      { reducedMotion: true },
      { environment: { route: "bandwidth-constrained" as const } },
    ] as const) {
      const controller = new MenuController({
        ...policy,
        scheduler,
        items: [{ id: "file", label: "File" }],
      });
      controller.dispatch({ kind: "command", commandId: "menu.submenu.open", itemId: "file" });
    }

    expect(delays).toEqual([]);
  });

  it("does not collapse ordinary remote submenu timing", () => {
    const delays: number[] = [];
    const controller = new MenuController({
      environment: { route: "remote" },
      scheduler: {
        schedule(_callback, delayMs) {
          delays.push(delayMs);
          return { cancel: () => undefined };
        },
      },
      items: [{ id: "file", label: "File" }],
    });

    controller.dispatch({ kind: "command", commandId: "menu.submenu.open", itemId: "file" });
    expect(delays).toEqual([150]);
  });

  it("opens or closes synchronously when the effective submenu delay is zero", () => {
    let schedules = 0;
    const controller = new MenuController({
      environment: { route: "bandwidth-constrained" },
      scheduler: {
        schedule() {
          schedules += 1;
          return { cancel: () => undefined };
        },
      },
      items: [{ id: "file", label: "File" }],
    });

    expect(
      controller.dispatch({ kind: "command", commandId: "menu.submenu.open", itemId: "file" }),
    ).toMatchObject({
      value: {
        changed: true,
        snapshot: { pendingSubmenuId: null, submenuOpenId: "file", revision: 1n },
      },
    });
    expect(
      controller.dispatch({ kind: "command", commandId: "menu.submenu.close", itemId: "file" }),
    ).toMatchObject({
      value: {
        changed: true,
        snapshot: { pendingSubmenuId: null, submenuOpenId: null, revision: 2n },
      },
    });
    expect(schedules).toBe(0);
  });

  it("does not retain a timer when a deterministic scheduler fires synchronously", () => {
    let cancelled = false;
    const controller = new MenuController({
      scheduler: {
        schedule(callback) {
          callback();
          return { cancel: () => (cancelled = true) };
        },
      },
      items: [{ id: "file", label: "File" }],
    });

    expect(
      controller.dispatch({ kind: "command", commandId: "menu.submenu.open", itemId: "file" }),
    ).toMatchObject({ value: { snapshot: { pendingSubmenuId: null, submenuOpenId: "file" } } });
    controller.dispose();
    expect(cancelled).toBe(true);
  });

  it("does not schedule submenu work after disposal", () => {
    let schedules = 0;
    const controller = new MenuController({
      scheduler: {
        schedule() {
          schedules += 1;
          return { cancel: () => undefined };
        },
      },
      items: [{ id: "file", label: "File" }],
    });
    controller.dispose();

    expect(
      controller.dispatch({ kind: "command", commandId: "menu.submenu.open", itemId: "file" }),
    ).toMatchObject({ ok: false, error: { code: "controller-disposed" } });
    expect(schedules).toBe(0);
  });

  it("uses one bounded focus state for printable menu typeahead", () => {
    const controller = new MenuController({
      items: [
        { id: "alpha", label: "Alpha" },
        { id: "bravo", label: "Bravo" },
        { id: "blocked", label: "Blocked", disabled: true },
      ],
    });

    expect(value(controller.dispatch({ kind: "keyboard", key: "b" }))).toMatchObject({
      commandId: "menu.typeahead",
      snapshot: { activeId: "bravo", activeIndex: 1 },
    });
    expect(
      value(controller.dispatch({ kind: "command", commandId: "menu.typeahead", text: "al" })),
    ).toMatchObject({
      commandId: "menu.typeahead",
      snapshot: { activeId: "alpha", activeIndex: 0 },
    });
  });

  it("keeps query, open state, and selection on one bounded dispatch path", () => {
    const controller = new ComboboxController({ items, open: false });

    expect(controller.snapshot).toMatchObject({ query: "", open: false, activeIndex: 0 });
    expect(value(controller.setQuery("one\nmatch"))).toMatchObject({
      query: "one match",
      open: false,
    });
    expect(value(controller.dispatch({ kind: "keyboard", key: "ArrowDown" }))).toMatchObject({
      commandId: "selection.next",
      snapshot: { open: true },
    });
    expect(
      value(controller.dispatch({ kind: "pointer", gesture: "activate", index: 1 })),
    ).toMatchObject({
      commandId: "selection.select",
      snapshot: { activeIndex: 1, selectedIndices: [1], open: false },
    });
    expect(value(controller.setOpen(true))).toMatchObject({ open: true });
    expect(value(controller.setQuery(""))).toMatchObject({ query: "" });
  });

  it("rejects disabled combobox items without closing the surface", () => {
    const controller = new ComboboxController({ items, open: true });
    expect(controller.dispatch({ kind: "pointer", gesture: "activate", index: 2 })).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(controller.snapshot.open).toBe(true);
    expect(controller.snapshot.selectedIndices).toEqual([0]);
  });

  it("opens from a context gesture and closes through Escape", () => {
    const controller = new ContextMenuController({ items });
    expect(value(controller.dispatch({ kind: "pointer", gesture: "context" }))).toMatchObject({
      commandId: "context-menu.open",
      snapshot: { open: true },
    });
    expect(value(controller.dispatch({ kind: "keyboard", key: "Escape" }))).toMatchObject({
      commandId: "context-menu.close",
      snapshot: { open: false },
    });
    expect(value(controller.dispatch({ kind: "keyboard", key: "ContextMenu" }))).toMatchObject({
      commandId: "context-menu.open",
      snapshot: { open: true },
    });
    expect(
      value(controller.dispatch({ kind: "command", commandId: "context-menu.select", index: 1 })),
    ).toMatchObject({
      commandId: "context-menu.select",
      snapshot: { activeIndex: 1, open: false },
    });
  });

  it("retains the invoker and bounded pointer invocation without changing menu selection", () => {
    const controller = new ContextMenuController({
      items,
      selectedId: "two",
      invokerId: "file-row",
    });

    expect(
      value(
        controller.dispatch({
          kind: "pointer",
          gesture: "context",
          column: 7,
          row: 3,
          index: 0,
          sourceId: "file-row",
        }),
      ),
    ).toMatchObject({
      snapshot: {
        open: true,
        activeId: "two",
        selectedIds: ["two"],
        invokerId: "file-row",
        invocation: { column: 7, row: 3 },
      },
    });

    expect(value(controller.dispatch({ kind: "keyboard", key: "Escape" }))).toMatchObject({
      snapshot: {
        open: false,
        activeId: "two",
        selectedIds: ["two"],
        invokerId: "file-row",
        invocation: { column: 7, row: 3 },
      },
    });
  });

  it("falls back to an unpositioned invocation for malformed pointer cells", () => {
    const controller = new ContextMenuController({ items });
    expect(
      controller.dispatch({ kind: "pointer", gesture: "context", column: -1, row: 2 }),
    ).toMatchObject({ ok: true, value: { snapshot: { open: true, invocation: null } } });
  });
});
