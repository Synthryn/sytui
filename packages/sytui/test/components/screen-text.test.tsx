import { createElement as h, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
  Input,
  Label,
  Radio,
  RadioGroup,
  SelectionIndicator,
  TextField,
  ToggleButton,
  Toolbar,
} from "../../src/components/index.ts";
import { Tab, TabList, Tabs } from "../../src/components/tabs/index.ts";
import { latestFocusHost, publicInstanceOf, type DirectInstance } from "../../src/react/index.ts";
import type { Box } from "./layout-support.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

/**
 * Two rules of the main screens, read back from the solved layout: every character of every text is
 * on the screen (no fill is painted over it), and no control is painted over a text beside it.
 */
const size = (name: "small" | "default" | "large"): ReactElement =>
  h(
    "div",
    { key: name, className: "flex flex-row items-start gap-[2ch]" },
    h(Button, { size: name }, `Save ${name}`),
    h(ToggleButton, { size: name }, `Bold ${name}`),
    h(TextField, { "aria-label": name, defaultValue: `Find ${name}` }, h(Input, { size: name })),
  );

const SCREENS: Readonly<Record<string, () => ReactElement>> = {
  sizes: () => screen(size("small"), size("default"), size("large")),
  app: () =>
    screen(
      h(
        Toolbar,
        { "aria-label": "main" },
        h(Button, null, "New"),
        h(ToggleButton, { defaultSelected: true }, "Pinned"),
        h(Badge, null, "3 new"),
      ),
      h(
        Card,
        { className: "w-[52ch]" },
        h(
          CardHeader,
          null,
          h(CardTitle, null, "Invite a teammate"),
          h(CardDescription, null, "They get an email with a link."),
        ),
        h(
          CardContent,
          null,
          h(TextField, { defaultValue: "Ada Lovelace" }, h(Label, null, "Name"), h(Input, null)),
          h(Checkbox, { defaultSelected: true }, "Can edit"),
          h(Checkbox, null, "Can invite others"),
        ),
        h(CardFooter, null, h(Button, { variant: "quiet" }, "Cancel"), h(Button, null, "Send")),
      ),
    ),
  indicators: () =>
    screen(
      h(
        Tabs,
        { defaultSelectedKey: "a" },
        h(
          TabList,
          { "aria-label": "Letters" },
          ...["Alpha", "Bravo"].map((word) =>
            h(
              Tab,
              { id: word === "Alpha" ? "a" : "b", key: word, textValue: word },
              h(SelectionIndicator, null),
              word,
            ),
          ),
        ),
      ),
      h(
        ToggleButton,
        { defaultSelected: true },
        h("text", null, "Chosen"),
        h(SelectionIndicator, null),
      ),
      h(
        RadioGroup,
        { "aria-label": "plan", defaultValue: "free" },
        h(Radio, { value: "free", className: "relative" }, "Free", h(SelectionIndicator, null)),
        h(Radio, { value: "paid", className: "relative" }, "Paid"),
      ),
    ),
};

function screen(...children: ReactNode[]): ReactElement {
  return h("div", { className: "flex flex-col items-start gap-4 pt-4 px-[2ch]" }, ...children);
}

/** Text that a screen covers on purpose. */
const COVERED: ReadonlySet<string> = new Set();

interface Text {
  readonly content: string;
  readonly box: Box;
  readonly instance: DirectInstance;
}

const contentOf = (instance: DirectInstance): string =>
  instance.text ?? instance.children.map(contentOf).join("");

/** Every outermost text of the tree with the box the layout gave it. */
function texts(): Text[] {
  const found: Text[] = [];
  const walk = (instance: DirectInstance): void => {
    const holdsText =
      instance.type === "text" ||
      instance.type === "input" ||
      instance.children.some((child) => child.type === "#text");
    if (holdsText) {
      const content = contentOf(instance).trim();
      const box = publicInstanceOf(instance).getRect();
      if (content !== "" && box !== null) found.push({ content, box, instance });
      return;
    }
    for (const child of instance.children) walk(child);
  };
  for (const root of latestFocusHost()?.roots() ?? []) walk(root);
  return found;
}

/** The words of `text` that are not on the screen inside its box. */
function missing(view: Mounted, { content, box }: Text): string[] {
  const seen = view
    .frame()
    .split("\n")
    .slice(box.row, box.row + box.height)
    .map((line) =>
      Array.from(line)
        .slice(box.column, box.column + box.width)
        .join(""),
    )
    .join("\n");
  return content.split(/\s+/u).filter((word) => !seen.includes(word));
}

const CONTROL_ROLES: ReadonlySet<unknown> = new Set(["button", "tab", "checkbox", "radio"]);

interface Control {
  readonly box: Box;
  readonly instance: DirectInstance;
}

/** Every control of the tree; an input carries no role. */
function controls(): Control[] {
  const found: Control[] = [];
  const walk = (instance: DirectInstance): void => {
    if (instance.type === "input" || CONTROL_ROLES.has(instance.props.role)) {
      const box = publicInstanceOf(instance).getRect();
      if (box !== null) found.push({ box, instance });
    }
    for (const child of instance.children) walk(child);
  };
  for (const root of latestFocusHost()?.roots() ?? []) walk(root);
  return found;
}

const meets = (a: Box, b: Box): boolean =>
  a.column < b.column + b.width &&
  b.column < a.column + a.width &&
  a.row < b.row + b.height &&
  b.row < a.row + a.height;

const within = (instance: DirectInstance | null, ancestor: DirectInstance): boolean =>
  instance !== null && (instance === ancestor || within(instance.parent, ancestor));

/** Each control that shares cells with a later control, or with a text, that is not its own. */
function overlaps(all: readonly Control[], beside: readonly Text[]): string[] {
  return all.flatMap(({ box, instance }, index) => [
    ...all
      .slice(index + 1)
      .filter((other) => meets(box, other.box) && !within(other.instance, instance))
      .map(() => `two controls at row ${String(box.row)}`),
    ...beside
      .filter((text) => meets(box, text.box) && !within(text.instance, instance))
      .map((text) => text.content),
  ]);
}

const SIZE = { columns: 100, rows: 30 };

describe.each(Object.entries(SCREENS))("the %s screen", (_name, draw) => {
  afterEach(unmountAll);

  it("shows every character of every text", async () => {
    const view = await mount(draw(), SIZE);
    const all = texts();
    expect(all.length).toBeGreaterThan(3);
    const covered = all
      .filter((text) => !COVERED.has(text.content))
      .flatMap((text) => missing(view, text));
    expect(covered, view.frame()).toEqual([]);
  });

  it("paints no control over another control or a text beside it", async () => {
    const view = await mount(draw(), SIZE);
    const all = controls();
    expect(all.length).toBeGreaterThan(2);
    expect(overlaps(all, texts()), view.frame()).toEqual([]);
  });
});
