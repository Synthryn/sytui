import { describe, expect, it } from "vitest";

import { Badge } from "../src/index.ts";
import type { UIElement } from "@sytui/jsx";
import { projectUi } from "./helpers.ts";

describe("Badge", () => {
  it("keeps status labels and bounded counts readable", () => {
    const badge = Badge({
      label: "queued jobs",
      tone: "success",
      count: Number.MAX_SAFE_INTEGER,
      maxCount: 9,
    });

    expect(textContent(badge)).toBe("[+] queued jobs (9+)");
    expect(badge.props).toMatchObject({
      semantics: { role: "status", name: "queued jobs", value: "9+" },
      style: { layout: { direction: "row", height: { kind: "cells", value: 1 } } },
    });
  });

  it("supports text and count variants without requiring a status colour", () => {
    const text = Badge({ label: "ready", variant: "text", count: 4 });
    const count = Badge({ label: "ready", variant: "count", count: 4 });

    expect(textContent(text)).toBe("ready");
    expect(text.props).toMatchObject({ semantics: { role: "status", value: "ready" } });
    expect(textContent(count)).toBe("ready (4)");
    expect(count.props).toMatchObject({ semantics: { role: "status", value: "4" } });
  });

  it("makes optional action and removal routes focusable and bounded", () => {
    const badge = Badge({
      id: "job-state",
      label: "running",
      actionCommandId: "job.inspect",
      actionLabel: "inspect running job",
      removable: true,
      removeCommandId: "job.remove",
    });
    const remove = badge.children.at(-1);

    expect(badge.props).toMatchObject({
      semantics: {
        role: "button",
        name: "running",
        value: "running",
        state: { disabled: false },
        relationships: ["job-state:remove"],
      },
      style: { interaction: { disabled: false, focusable: true } },
      bindings: [
        {
          commandId: "job.inspect",
          title: "inspect running job",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });
    expect(remove?.props).toMatchObject({
      id: "job-state:remove",
      semantics: { role: "button", name: "remove running", state: { disabled: false } },
      style: {
        layout: {
          width: { kind: "cells", value: 3 },
          height: { kind: "cells", value: 1 },
          overflow: "clip",
        },
        interaction: { disabled: false, focusable: true },
      },
      bindings: [
        {
          commandId: "job.remove",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }, { keys: ["Escape"] }],
        },
      ],
    });
    const scene = projectUi(badge);
    expect(scene.nodes.some((node) => node.semantics?.name === "running")).toBe(true);
    expect(scene.nodes.some((node) => node.semantics?.name === "remove running")).toBe(true);
  });

  it("keeps a removable-only root passive while honoring caller root bindings", () => {
    const removable = Badge({ id: "tag", label: "tag", removable: true });
    const bound = Badge({
      label: "inspectable",
      bindings: [{ commandId: "badge.inspect" }],
    });

    expect(removable.props).toMatchObject({
      semantics: { role: "status" },
      style: { interaction: { focusable: false } },
    });
    expect(removable.children.at(-1)?.props).toMatchObject({
      semantics: { role: "button" },
      style: { interaction: { focusable: true } },
    });
    expect(bound.props).toMatchObject({
      semantics: { role: "button", name: "inspectable" },
      style: { interaction: { focusable: true } },
      bindings: [{ commandId: "badge.inspect" }],
    });
  });

  it("retains non-colour cues and caller-owned part styles", () => {
    const badge = Badge({
      label: "attention",
      status: "danger",
      noColor: true,
      partStyles: {
        root: { className: "badge-root", style: { paint: { background: "canvas" } } },
        icon: { className: "badge-icon" },
        label: { className: "badge-label" },
        count: { className: "badge-count" },
        remove: { className: "badge-remove" },
      },
      count: 2,
    });

    expect(textContent(badge)).toBe("[x] attention (2)");
    expect(badge.props.className).toContain("badge-root");
    expect(badge.props.className).not.toContain("fg-danger");
    expect(badge.props).toMatchObject({ style: { paint: { background: "canvas" } } });
    expect(badge.children[0]?.props.className).toBe("badge-icon");
    expect(badge.children[1]?.props.className).toBe("badge-label");
    expect(badge.children[2]?.props.className).toBe("badge-count");
  });

  it("reserves a one-cell row for tiny and forced-cell layouts", () => {
    const badge = Badge({ label: "long status", columns: 1 });

    expect(badge.props).toMatchObject({
      style: {
        layout: {
          height: { kind: "cells", value: 1 },
          overflow: "clip",
        },
      },
    });
  });
});

function textContent(element: UIElement): string {
  const ownText = typeof element.props.text === "string" ? element.props.text : "";
  return `${ownText}${element.children.map(textContent).join("")}`;
}
