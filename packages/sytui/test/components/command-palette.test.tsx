import { createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  CommandPalette,
  type CommandPaletteProps,
  type CommandPaletteSource,
} from "../../src/components/command-palette/index.ts";
import { Button } from "../../src/components/button/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import doc from "../../../../showcase/src/docs/command-palette/command-palette.doc.tsx";
import { checkDoc, DOC_TIMEOUT } from "./check-doc.ts";
import { names } from "./list-support.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const SIZE = { columns: 80, rows: 24 };

const COMMANDS: CommandPaletteSource = {
  id: "commands",
  title: "Commands",
  items: [
    { id: "new", label: "New session", shortcut: "Ctrl+N", owner: "core" },
    { id: "model", label: "Switch model" },
    { id: "settings", label: "Open settings", keywords: "preferences config" },
    { id: "nope", label: "Disabled thing", isDisabled: true },
  ],
};
const SESSIONS: CommandPaletteSource = {
  id: "sessions",
  title: "Sessions",
  items: [{ id: "s1", label: "New parser session" }],
};

type Ran = [item: string, source: string][];

function palette(
  props: Partial<CommandPaletteProps> = {},
  ran: Ran = [],
  opened: boolean[] = [],
): ReactElement {
  return h(CommandPalette, {
    defaultOpen: true,
    sources: [COMMANDS, SESSIONS],
    onAction: (item, source) => ran.push([item.id, source.id]),
    onOpenChange: (open) => opened.push(open),
    ...props,
  });
}

/** The palette's input when it names `option` in aria-activedescendant, else null. */
const highlighted = (view: Mounted, option: string) =>
  view.queryByRole("textbox", { name: "Command palette", activeDescendant: option });

const options = (view: Mounted): string[] => names(view, "option");

/** A lone Escape byte is held back by the key parser until nothing follows it. */
const escape = async (view: Mounted): Promise<void> => {
  await view.user.keyboard("{Escape}");
  await new Promise((resolve) => setTimeout(resolve, 150));
};

async function until(check: () => boolean): Promise<void> {
  for (let tries = 0; tries < 50 && !check(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function Page({ opened = [] }: { opened?: boolean[] }): ReactElement {
  const [open, setOpen] = useState(false);
  return h(
    "view",
    { className: "flex-col" },
    h(Button, { id: "opener", onPress: () => setOpen(true) }, "open palette"),
    h(CommandPalette, {
      sources: [COMMANDS, SESSIONS],
      isOpen: open,
      onOpenChange: (next) => {
        opened.push(next);
        setOpen(next);
      },
    }),
  );
}

describe("CommandPalette", () => {
  afterEach(unmountAll);

  it(
    "matches its doc module",
    async () => {
      expect(
        (
          await checkDoc(
            doc,
            new URL(
              "../../../../showcase/src/docs/command-palette/command-palette.doc.tsx",
              import.meta.url,
            ).pathname,
          )
        ).size,
      ).toBeGreaterThan(0);
    },
    DOC_TIMEOUT,
  );

  it("opens with the input focused and every item grouped under its source's title", async () => {
    const view = await mount(palette(), SIZE);
    expect(getFocused()?.kind).toBe("input");
    expect(options(view)).toEqual([
      "New session",
      "Switch model",
      "Open settings",
      "Disabled thing",
      "New parser session",
    ]);
    const frame = view.frame();
    expect(frame).toContain("Commands");
    expect(frame).toContain("Sessions");
    expect(frame).toContain("Ctrl+N");
    expect(frame).toContain("core");
    expect(frame).toContain("Esc close");
  });

  it("filters by a fuzzy subsequence and ranks the tightest match first within a group", async () => {
    const view = await mount(palette(), SIZE);
    await view.user.type("ns");
    // "New session" matches n..s at word starts; "Open settings" has n, then s only later.
    expect(options(view)).toEqual(["New session", "Open settings", "New parser session"]);
  });

  it("ranks a prefix and word-start match above a scattered one", async () => {
    const view = await mount(
      palette({
        sources: [
          {
            id: "x",
            items: [
              { id: "scattered", label: "xaxbxcx" },
              { id: "prefix", label: "abc things" },
            ],
          },
        ],
      }),
      SIZE,
    );
    await view.user.type("abc");
    expect(options(view)).toEqual(["abc things", "xaxbxcx"]);
  });

  it("matches words that are not drawn", async () => {
    const view = await mount(palette(), SIZE);
    await view.user.type("pref");
    expect(options(view)).toEqual(["Open settings"]);
  });

  it("shows the empty state when nothing matches", async () => {
    const view = await mount(palette(), SIZE);
    await view.user.type("zzz");
    expect(options(view)).toEqual([]);
    expect(view.frame()).toContain("No matching commands");
  });

  it("highlights the first enabled result on open, so Enter runs it", async () => {
    const ran: Ran = [];
    const view = await mount(palette({}, ran), SIZE);
    expect(highlighted(view, "New session")).not.toBeNull();
    await view.user.keyboard("{Enter}");
    expect(ran).toEqual([["new", "commands"]]);
  });

  it("skips a disabled first result when choosing the default", async () => {
    const view = await mount(
      palette({
        sources: [
          {
            id: "x",
            items: [
              { id: "off", label: "Off", isDisabled: true },
              { id: "on", label: "On" },
            ],
          },
        ],
      }),
      SIZE,
    );
    expect(highlighted(view, "On")).not.toBeNull();
  });

  it("moves the highlight from the first result with the arrows and runs it with Enter", async () => {
    const ran: Ran = [];
    const opened: boolean[] = [];
    const view = await mount(palette({}, ran, opened), SIZE);
    await view.user.keyboard("{ArrowDown}");
    expect(highlighted(view, "Switch model")).not.toBeNull();
    await view.user.keyboard("{Enter}");
    expect(ran).toEqual([["model", "commands"]]);
    expect(opened).toEqual([false]);
    expect(view.frame()).not.toContain("Type a command");
  });

  it("highlights the first result again after each change of the query", async () => {
    const ran: Ran = [];
    const view = await mount(palette({}, ran), SIZE);
    await view.user.keyboard("{ArrowDown}{ArrowDown}");
    expect(highlighted(view, "Open settings")).not.toBeNull();
    await view.user.type("parser");
    expect(highlighted(view, "New parser session")).not.toBeNull();
    await view.user.keyboard("{Enter}");
    expect(ran).toEqual([["s1", "sessions"]]);
  });

  // Index 0: the empty query; index 1: any typed query.
  const RANKINGS = [
    [
      { id: "alpha", label: "Alpha" },
      { id: "zebra", label: "Zebra" },
    ],
    [
      { id: "zebra", label: "Zebra" },
      { id: "alpha", label: "Alpha" },
    ],
  ];

  it("highlights the new first result when a source reorders and keeps the old first one", async () => {
    const ran: Ran = [];
    const ranked: CommandPaletteSource = {
      id: "ranked",
      title: "Ranked",
      // The source ranks for itself: a query moves "Zebra" ahead of "Alpha", which stays listed.
      items: (query) => RANKINGS.slice(Math.min(query.length, 1)).slice(0, 1).flat(),
    };
    const view = await mount(palette({ sources: [ranked] }, ran), SIZE);
    expect(highlighted(view, "Alpha")).not.toBeNull();
    await view.user.type("z");
    await until(() => options(view)[0] === "Zebra");
    expect(highlighted(view, "Zebra")).not.toBeNull();
    await view.user.keyboard("{Enter}");
    expect(ran).toEqual([["zebra", "ranked"]]);
  });

  it("runs a result that is pressed, and never a disabled one", async () => {
    const ran: Ran = [];
    const view = await mount(palette({ closeOnAction: false }, ran), SIZE);
    await view.user.press(view.getByText("Disabled thing"));
    expect(ran).toEqual([]);
    await view.user.press(view.getByText("Switch model"));
    expect(ran).toEqual([["model", "commands"]]);
    expect(view.frame()).toContain("Type a command");
  });

  it("closes on Escape and gives focus back to what opened it", async () => {
    const opened: boolean[] = [];
    const view = await mount(h(Page, { opened }), SIZE);
    expect(view.frame()).not.toContain("Type a command");
    await view.user.press(view.getByText("open palette"));
    expect(view.frame()).toContain("Type a command");
    await escape(view);
    expect(view.frame()).not.toContain("Type a command");
    expect(opened).toEqual([false]);
    expect(getFocused()?.id).toBe("opener");
  });

  it("starts each opening with an empty query", async () => {
    const view = await mount(h(Page), SIZE);
    await view.user.press(view.getByText("open palette"));
    await view.user.type("zzz");
    expect(options(view)).toEqual([]);
    await escape(view);
    await view.user.press(view.getByText("open palette"));
    expect(options(view)).toContain("New session");
  });

  it("asks an async source for each query and shows what it returns", async () => {
    const asked: string[] = [];
    const files: CommandPaletteSource = {
      id: "files",
      title: "Files",
      items: (query) => {
        asked.push(query);
        return Promise.resolve(
          ["main.ts", "palette.ts"]
            .filter((name) => name.includes(query))
            .map((name) => ({ id: name, label: name })),
        );
      },
    };
    const view = await mount(palette({ sources: [files] }), SIZE);
    await until(() => options(view).length === 2);
    expect(options(view)).toEqual(["main.ts", "palette.ts"]);
    await view.user.type("pal");
    await until(() => options(view).length === 1);
    expect(options(view)).toEqual(["palette.ts"]);
    expect(asked[0]).toBe("");
    expect(asked.at(-1)).toBe("pal");
  });

  it("drops a stale answer that arrives after a newer query", async () => {
    const resolvers = new Map<string, () => void>();
    const slow: CommandPaletteSource = {
      id: "slow",
      items: (query) =>
        new Promise((resolve) => {
          resolvers.set(query, () => resolve([{ id: query, label: `for ${query}` }]));
        }),
    };
    const view = await mount(palette({ sources: [slow] }), SIZE);
    await view.user.type("a");
    resolvers.get("a")?.();
    resolvers.get("")?.();
    await until(() => options(view).length > 0);
    expect(options(view)).toEqual(["for a"]);
  });

  it("says so when an async source fails", async () => {
    const broken: CommandPaletteSource = {
      id: "broken",
      title: "Broken",
      items: () => Promise.reject(new Error("offline")),
    };
    const view = await mount(palette({ sources: [broken, COMMANDS] }), SIZE);
    await until(() => view.frame().includes("Broken could not load"));
    expect(view.frame()).toContain("Broken could not load");
    expect(options(view)).toContain("New session");
  });

  it("caps the results it draws at maxResults", async () => {
    const many: CommandPaletteSource = {
      id: "many",
      items: Array.from({ length: 500 }, (_, i) => ({ id: String(i), label: `item ${String(i)}` })),
    };
    const view = await mount(palette({ sources: [many], maxResults: 7 }), SIZE);
    expect(options(view)).toHaveLength(7);
  });
});
