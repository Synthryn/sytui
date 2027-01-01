import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { ErrorBoundary } from "../../src/components/error-boundary/index.ts";
import { ListBox, ListBoxItem } from "../../src/components/list-box/index.ts";
import { Notice } from "../../src/components/notice/index.ts";
import { Popover } from "../../src/components/popover/index.ts";
import { Select, SelectValue } from "../../src/components/select/index.ts";
import { Sheet } from "../../src/components/sheet/index.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import { mount, unmountAll } from "./support.ts";

const handles = new Map<string, DirectHandle>();
const keep = (id: string) => (handle: DirectHandle | null) => {
  if (handle !== null) handles.set(id, handle);
};
const rect = (id: string) => {
  const found = handles.get(id)?.getRect();
  if (!found) throw new Error(`${id} is not on the screen`);
  return found;
};

const Broken = (): ReactElement => {
  const thrown: unknown = Object.create(null);
  throw thrown;
};

describe("the shared look", () => {
  afterEach(unmountAll);

  it("draws a control with an unknown size name at the default size", async () => {
    const props = { ref: keep("old") };
    // Only untyped code can pass a name the type does not list.
    Reflect.set(props, "size", "lg");
    await mount(
      h(
        "div",
        { className: "flex flex-row items-start" },
        h(Button, props, "old"),
        h(Button, { ref: keep("new") }, "new"),
      ),
      { columns: 30, rows: 6 },
    );
    expect(rect("old").height).toBe(rect("new").height);
  });

  it("draws an unknown variant or tone as the default one and says so once", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-look-"));
    const log = join(directory, "events.jsonl");
    vi.stubEnv("SYTUI_LOG", `warn,file=${log}`);
    try {
      const button = {};
      Reflect.set(button, "variant", "default");
      const notice = {};
      Reflect.set(notice, "tone", "danger");
      const view = await mount(
        h(
          "div",
          { className: "flex flex-col" },
          h(Button, button, "Save"),
          h(Button, button, "Again"),
          h(Notice, notice, "Heads up"),
        ),
        { columns: 30, rows: 12 },
      );
      expect(view.frame()).toContain("Save");
      expect(view.frame()).toContain("Heads up");
      const unknown = readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line.includes("sytui.control.unknown"));
      expect(unknown).toHaveLength(2);
      expect(unknown[0]).toContain("sytui.control.unknown-variant");
      expect(unknown[0]).toContain("primary, secondary, destructive, quiet");
      expect(unknown[0]).toContain("the default variant is called primary");
      expect(unknown[1]).toContain("sytui.control.unknown-tone");
      expect(unknown[1]).toContain("neutral, info, success, warning, destructive");
    } finally {
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("insets the empty state of a list like its items", async () => {
    const view = await mount(
      h(ListBox, {
        "aria-label": "files",
        renderEmptyState: () => "Nothing here",
        children: [],
      }),
      { columns: 30, rows: 4 },
    );
    expect(view.frame().split("\n")[0]?.indexOf("Nothing"), view.frame()).toBe(1);
  });

  it("shows a thrown value that has no text form instead of failing again", async () => {
    const view = await mount(h(ErrorBoundary, null, h(Broken)), { columns: 50, rows: 6 });
    expect(view.frame()).toContain("[unprintable error]");
  });

  it("lets a string class restyle a sheet", async () => {
    await mount(
      h(
        Sheet,
        { defaultOpen: true, side: "right", className: "w-[20ch]", ref: keep("sheet") },
        "body",
      ),
      { columns: 80, rows: 10 },
    );
    expect(rect("sheet").width).toBe(20);
  });

  it("fills a wide select popup with its list", async () => {
    await mount(
      h(
        Select,
        { "aria-label": "size", defaultOpen: true, className: "flex flex-col w-[50ch]" },
        h(Button, { className: "w-full" }, h(SelectValue)),
        h(
          Popover,
          { ref: keep("popup") },
          h(ListBox, { ref: keep("list") }, h(ListBoxItem, { id: "a" }, "Small")),
        ),
      ),
      { columns: 60, rows: 14 },
    );
    expect(rect("list").width).toBeGreaterThanOrEqual(rect("popup").width - 2);
  });
});
