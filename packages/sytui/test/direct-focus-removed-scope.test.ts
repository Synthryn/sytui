import { createElement, useLayoutEffect, type ReactElement, type RefObject } from "react";
import { describe, expect, it } from "vitest";
import type { DirectHandle } from "../src/react/index.ts";
import { useHandleRef } from "../src/components/shared/utils.ts";
import { createFixture, h } from "./direct-events-helpers.ts";

/** Asks for focus as it mounts, like `autoFocus`. */
const focusIn = (ref: RefObject<DirectHandle | null>): void => ref.current?.focus();

function AutoFocus({ log }: { readonly log: string[] }): ReactElement {
  const ref = useHandleRef();
  useLayoutEffect(() => focusIn(ref), [ref]);
  return h("view", { id: "auto", ref, focusable: true, onKeyDown: () => log.push("auto") });
}

/** A page whose modal sheet holds the focus; `open` false removes the sheet from the tree. */
const page = (open: boolean, log: string[]) =>
  h(
    "view",
    { id: "root", onKeyDownCapture: (event: { key: string }) => log.push(`root:${event.key}`) },
    h("view", { id: "opener", focusable: true }),
    open
      ? h("overlay", { layer: "modal", id: "sheet" }, h("view", { id: "field", focusable: true }))
      : null,
  );

const modalSheet = (open: boolean, log: string[]) =>
  h(
    "view",
    { id: "root" },
    h("view", { id: "composer", focusable: true }),
    open
      ? h(
          "overlay",
          { layer: "modal" },
          h("view", { id: "field", focusable: true, onKeyDown: () => log.push("field") }),
        )
      : null,
  );

describe("a key that arrives after a modal scope left the tree, before it is published", () => {
  it("reaches the restore target's handlers instead of being dropped", async () => {
    const log: string[] = [];
    const fixture = createFixture();
    fixture.render(page(false, log));
    fixture.render(page(true, log));
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("field"));
    // React commits the close; the host has not published it yet.
    fixture.root.flushSync(() => fixture.root.render(page(false, log)));
    await fixture.key("p");
    expect(log).toEqual(["root:p"]);
  });

  it("types into the restore target when it is an input", async () => {
    const values: string[] = [];
    const composer = h("input", {
      id: "composer",
      onChange: (value: string) => values.push(value),
    });
    const sheet = h("overlay", { layer: "modal" }, h("view", { id: "field", focusable: true }));
    const fixture = createFixture();
    fixture.render(h("view", null, composer));
    fixture.render(h("view", null, composer, sheet));
    fixture.root.flushSync(() => fixture.root.render(h("view", null, composer)));
    await fixture.key("h");
    expect(values).toEqual(["h"]);
  });

  it("moves host focus off the removed node in the same commit", () => {
    const fixture = createFixture();
    fixture.render(page(false, []));
    fixture.render(page(true, []));
    fixture.render(page(false, []));
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("opener"));
  });
});

describe("a sheet swapped for another that requests focus on mount", () => {
  it("sends a key before publication to the successor, not the restored opener", async () => {
    const log: string[] = [];
    const opener = h("view", {
      id: "opener",
      focusable: true,
      onKeyDown: () => log.push("opener"),
    });
    const first = h("overlay", { layer: "modal" }, h("view", { id: "field", focusable: true }));
    const next = h("overlay", { layer: "modal" }, createElement(AutoFocus, { log }));
    const fixture = createFixture();
    fixture.render(h("view", null, opener));
    fixture.render(h("view", null, opener, first));
    fixture.root.flushSync(() => fixture.root.render(h("view", null, opener, next)));
    await fixture.key("p");
    // The opener sits outside the new modal: a key there would run the composer under it.
    expect(log).toEqual(["auto"]);
  });
});

describe("a sheet swapped for a step that requests focus, once host focus fell to nothing", () => {
  it("still sends a key to the requested successor until its publication lands", async () => {
    const log: string[] = [];
    const first = h("overlay", { layer: "modal" }, h("view", { id: "field", focusable: true }));
    const next = h("overlay", { layer: "modal" }, createElement(AutoFocus, { log }));
    const fixture = createFixture();
    fixture.render(h("view", null, first));
    fixture.root.flushSync(() => fixture.root.render(h("view", null, next)));
    // The publication that drops the removed field lands before the one that focuses its successor.
    fixture.host.focusNode(null);
    await fixture.key("p");
    expect(log).toEqual(["auto"]);
  });
});

describe("text after a modal left the tree, once host focus fell to nothing before focus synced", () => {
  it("types into the restore target, not the page", async () => {
    const values: string[] = [];
    const composer = h("input", {
      id: "composer",
      onChange: (value: string) => values.push(value),
    });
    const sheet = h("overlay", { layer: "modal" }, h("view", { id: "field", focusable: true }));
    const fixture = createFixture();
    fixture.render(h("view", null, composer));
    fixture.render(h("view", null, composer, sheet));
    fixture.root.flushSync(() => fixture.root.render(h("view", null, composer)));
    // The publication drops the removed field; the stroke arrives before focus syncs to that.
    fixture.host.focusNode(null);
    await fixture.key("h");
    expect(values).toEqual(["h"]);
  });
});

describe("a key while nothing is focused", () => {
  it("goes to the page like document.body: its capture handlers run", async () => {
    const log: string[] = [];
    const fixture = createFixture();
    fixture.render(page(true, log));
    fixture.host.focusNode(null);
    await fixture.key("p");
    expect(log).toEqual(["root:p"]);
  });
});

describe("a key while nothing is focused in an app wrapped in a theme scope", () => {
  it("goes to the first element inside the scope", async () => {
    const log: string[] = [];
    const fixture = createFixture();
    fixture.render(h("theme-scope", { scopeId: 7 }, page(true, log)));
    fixture.host.focusNode(null);
    await fixture.key("p");
    expect(log).toEqual(["root:p"]);
  });
});

describe("an app command pressed after a modal left the tree, before it is published", () => {
  it("runs, and the removed modal's field gets no key", async () => {
    const log: string[] = [];
    const commands: string[] = [];
    const fixture = createFixture({
      bindings: [
        {
          id: "palette.open",
          title: "Open",
          source: "application",
          keyboardRoutes: [{ keys: [{ key: "p", modifiers: ["control"] }] }],
        },
      ],
      onCommand: (invocation) => {
        commands.push(invocation.commandId);
      },
    });
    fixture.render(modalSheet(false, log));
    fixture.render(modalSheet(true, log));
    fixture.root.flushSync(() => fixture.root.render(modalSheet(false, log)));
    await fixture.key("p", "press", ["control"]);
    expect(commands).toEqual(["palette.open"]);
    expect(log).toEqual([]);
  });
});
