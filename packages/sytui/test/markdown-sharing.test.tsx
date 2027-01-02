import { createElement as h, Suspense, use, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "../src/components/markdown/index.ts";
import { MarkdownFit } from "../src/components/markdown/markdown-fit.ts";
import { latestFocusHost, type DirectInstance } from "../src/react/index.ts";
import { publicInstanceOf } from "../src/react/direct/public-instance.ts";
import { RoomSharing } from "../src/react/direct/room-sharing.ts";
import { mount, unmountAll, type Mounted } from "./components/support.ts";

const LIMIT = 1_280;
/** The commits that the sharing adds to one change at most: the texts that give way, and those that grow. */
const MOST_COMMITS = 2;
/** The same when a reader opened code: how much of it can stay shows only once the rest is cut. */
const MOST_WITH_CODE = 8;

vi.mock(import("../src/react/host-props.ts"), async (load) => ({
  ...(await load()),
  MAX_ELEMENTS: 1_280,
}));

const size = (instance: DirectInstance): number =>
  instance.children.reduce((sum, child) => sum + size(child), 1);
const roots = (): readonly DirectInstance[] => latestFocusHost()?.roots() ?? [];
const mounted = (): number => roots().reduce((sum, root) => sum + size(root), 0);

function documents(): DirectInstance[] {
  const found: DirectInstance[] = [];
  const read = (instance: DirectInstance): void => {
    if (instance.props["data-markdown"] === "document") found.push(instance);
    else instance.children.forEach(read);
  };
  roots().forEach(read);
  return found;
}

function textOf(instance: DirectInstance): string {
  return `${instance.text ?? ""}${instance.children.map(textOf).join("\n")}`;
}

const isCut = (document: DirectInstance): boolean =>
  document.children.some(({ props }) => props["data-markdown"] === "cut");

/** What each text shows, the oldest first: `whole`, `note`, or the lines of a part. */
const picture = (): string[] =>
  documents().map((document) => {
    if (!isCut(document)) return "whole";
    return /shown: (\d+)/u.exec(textOf(document))?.[1] ?? "note";
  });

const wholeAtTheEnd = (shown: readonly string[]): number =>
  shown.length - 1 - shown.findLastIndex((state) => state !== "whole");

interface Message {
  readonly id: number;
  /** Stands in the code of `source`; another one closes what a reader opened. */
  readonly version?: number;
  readonly source: string;
  readonly isHidden?: boolean;
}

const plain = (count: number): string =>
  Array.from({ length: count }, (_, at) => `Line ${at} is **bold**.`).join("\n\n");
const rich = (count: number): string =>
  Array.from({ length: count }, (_, at) => `Line ${at} has **bold** and \`code\`.`).join("\n\n");

const messages = (from: number, to: number, source: string): Message[] =>
  Array.from({ length: to - from }, (_, index) => ({ id: from + index, source }));

const never = new Promise<never>(() => undefined);
const Gate = ({ isShut }: { readonly isShut: boolean }): null => (isShut ? use(never) : null);

/** The commits in which texts drew what they were given, since the last call. */
function takeCommits(): number {
  const give = vi.spyOn(MarkdownFit.prototype, "give");
  const committed = vi.spyOn(RoomSharing.prototype, "committed");
  const gives = give.mock.invocationCallOrder;
  const ends = committed.mock.invocationCallOrder;
  const count = ends.filter((end, index) => {
    const start = ends[index - 1] ?? 0;
    return gives.some((at) => at > start && at < end);
  }).length;
  give.mockClear();
  committed.mockClear();
  return count;
}

function chat(list: readonly Message[], others = 0): ReactElement {
  return h(
    "div",
    null,
    h(
      "div",
      null,
      Array.from({ length: others }, (_, index) => h("span", { key: index }, "row")),
    ),
    list.map(({ id, source, version = 0, isHidden = false }) =>
      h(
        Suspense,
        { key: id, fallback: h("p", null, "waits") },
        h(Gate, { isShut: isHidden }),
        h(Markdown, {
          source: source.replaceAll("VERSION", String(version)),
          copyable: false,
          streaming: true,
          codeBlock: { maxLines: 4 },
        }),
      ),
    ),
  );
}

const code = (lines: number): string =>
  `\`\`\`ts\n${Array.from({ length: lines }, (_, at) => `f(${at}, VERSION);`).join("\n")}\n\`\`\``;

/** What a reader presses to see all lines of a code. */
function notesOfCode(): DirectInstance[] {
  const found: DirectInstance[] = [];
  const read = (instance: DirectInstance): void => {
    if (instance.props.role === "button" && /more line/u.test(textOf(instance)))
      found.push(instance);
    else instance.children.forEach(read);
  };
  roots().forEach(read);
  return found;
}

/** When `isOpening`, opens the code at `part` of all that is closed, and says how many commits that took. */
async function openCode(view: Mounted, isOpening: boolean, part: number): Promise<number> {
  const notes = isOpening ? notesOfCode() : [];
  const note = notes[Math.floor(part * notes.length)];
  if (note === undefined) return 0;
  publicInstanceOf(note).focus();
  takeCommits();
  await view.user.keyboard("{Enter}");
  return takeCommits();
}

/** Draws `element`
 and says how many commits that took. */
async function update(view: Mounted, element: ReactElement): Promise<number> {
  takeCommits();
  await view.rerender(element);
  return takeCommits();
}

function seeded(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
}

const BLOCKS: readonly ((at: number) => string)[] = [
  (at) => `Line ${at} is **bold**.`,
  (at) => `- item ${at}\n- with \`code\`\n  - and more`,
  (at) => `| a | b |\n|---|---|\n| ${at} | *c* |`,
  (at) => `> quote ${at} [link](https://a.b)`,
  (at) => `\`\`\`ts\nconst a${at} = f(${at});\n\`\`\``,
  () => code(16),
];

interface App {
  readonly list: readonly Message[];
  /** Elements beside the messages. */
  readonly others: number;
}

/** The message without what a reader opened in it. */
const closed = (message: Message): Message => ({
  ...message,
  version: (message.version ?? 0) + 1,
});

/** An app that changes by chance: messages come, go, grow and hide, and so does what is beside them. */
function changing(random: () => number): (app: App) => App {
  let next = 0;
  const pick = (most: number): number => Math.floor(random() * most);
  const source = (count: number): string =>
    Array.from({ length: count }, (_, at) => BLOCKS[pick(BLOCKS.length)]?.(at)).join("\n\n");
  const made = (): Message[] =>
    Array.from({ length: pick(8) }, () => ({ id: next++, source: source(1 + pick(40)) }));
  return ({ list, others }) => {
    const chosen = pick(list.length);
    const change = (edit: (message: Message) => Message): readonly Message[] =>
      list.map((message, at) => (at === chosen ? edit(message) : message));
    switch (pick(8)) {
      case 0:
        return { list: [...made(), ...list], others };
      case 1:
        return { list: [...list, ...made()], others };
      case 2:
        return { list: list.filter(() => random() < 0.8), others };
      case 3:
        return { list, others: Math.min(400, Math.max(0, others + pick(80) - 40)) };
      case 4:
        return { list: change((one) => ({ ...one, isHidden: one.isHidden !== true })), others };
      case 5:
        return { list: change(closed), others };
      default: {
        const more = source(1 + pick(20));
        return { list: change((one) => ({ ...one, source: `${one.source}\n\n${more}` })), others };
      }
    }
  };
}

/** The texts that are whole although a newer one is not, without those as small as the note. */
function wholeBeforeCut(): DirectInstance[] {
  const all = documents();
  return all
    .slice(0, Math.max(0, all.findLastIndex(isCut)))
    .filter((document) => !isCut(document) && size(document) > 3);
}

describe("many Markdown texts in one app", () => {
  afterEach(unmountAll);

  it.each<readonly [string, readonly Message[], readonly Message[], number]>([
    ["20 older above 12", messages(20, 32, plain(30)), messages(0, 32, plain(30)), 7],
    ["30 at once", [], messages(0, 30, plain(30)), 7],
    ["14 older above 12", messages(14, 26, plain(20)), messages(0, 26, plain(20)), 11],
    ["40 with bold and code", messages(0, 2, rich(20)), messages(0, 40, rich(20)), 7],
  ])("end in few commits with the newest whole: %s", async (_name, before, after, whole) => {
    const view = await mount(chat(before));
    expect(await update(view, chat(after))).toBeLessThanOrEqual(MOST_COMMITS);
    const shown = picture();
    expect(shown).toHaveLength(after.length);
    expect(wholeAtTheEnd(shown)).toBeGreaterThanOrEqual(whole);
    expect(shown[0]).toBe("note");
    expect(mounted()).toBeLessThanOrEqual(LIMIT);
  });

  it("make room in steps for the newest while it streams", async () => {
    const older = messages(0, 20, plain(20));
    const view = await mount(chat([...older, { id: 20, source: plain(1) }]));
    const seen: string[] = [];
    for (let lines = 2; lines <= 200; lines += 2) {
      const count = await update(view, chat([...older, { id: 20, source: plain(lines) }]));
      expect(count).toBeLessThanOrEqual(MOST_COMMITS);
      const shown = picture();
      expect(shown.at(-1)).toBe("whole");
      seen.push(shown.join(" "));
    }
    // 1,000 elements more, in steps of 20 or more.
    expect(seen.filter((shown, at) => shown !== seen[at - 1]).length).toBeLessThan(60);
  });

  it("show a short text beside much other content", async () => {
    await mount(chat(messages(0, 1, plain(10)), 1_100));
    expect(picture()).toEqual(["whole"]);
  });

  it("grow back after Suspense hid them", async () => {
    const source = plain(100);
    const view = await mount(chat([{ id: 0, source }], 1_100));
    expect(Number(picture()[0])).toBeGreaterThan(0);
    await view.rerender(chat([{ id: 0, source, isHidden: true }], 1_100));
    await view.rerender(chat([{ id: 0, source, isHidden: true }]));
    await view.rerender(chat([{ id: 0, source }]));
    expect(picture()).toEqual(["whole"]);
  });

  it.each<readonly [string, Message]>([
    ["is closed", { id: 0, source: code(70), version: 1 }],
    ["makes way for another text", { id: 0, source: plain(180) }],
  ])("take no more room than before once an opened code %s", async (_name, after) => {
    const view = await mount(chat([{ id: 0, source: code(70) }], 300));
    await openCode(view, true, 0);
    expect(mounted()).toBeGreaterThan(700);
    await view.rerender(chat([{ id: 0, source: code(70) }]));
    await view.rerender(chat([after]));
    const shown = [picture(), mounted()];
    await unmountAll();
    await mount(chat([after]));
    expect(shown).toEqual([picture(), mounted()]);
    expect(picture()).toEqual(["whole"]);
  });

  it.each([
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((seed) => ({ seed, isOpening: false, most: MOST_COMMITS })),
    ...[9, 10, 18, 22].map((seed) => ({ seed, isOpening: true, most: MOST_WITH_CODE })),
  ])(
    "show the same whatever came before, the newest first: seed $seed, code opened $isOpening",
    async ({ seed, isOpening, most }) => {
      const random = seeded(seed);
      const change = changing(random);
      let app: App = { list: [], others: 0 };
      const view = await mount(chat(app.list, app.others));
      for (let step = 0; step < 14; step += 1) {
        app = change(app);
        expect(await update(view, chat(app.list, app.others))).toBeLessThanOrEqual(most);
        expect(await openCode(view, isOpening, random())).toBeLessThanOrEqual(most);
      }
      const all = chat(
        app.list.map((one) => ({ ...closed(one), isHidden: false })),
        app.others,
      );
      await view.rerender(all);
      const shown = picture();
      expect(wholeBeforeCut()).toEqual([]);
      await unmountAll();
      await mount(all);
      expect(picture()).toEqual(shown);
    },
  );
});
