import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { render, type RenderResult } from "../../src/testing.ts";
import cases from "./data/css.json" with { type: "json" };
import { failedCase, isRecord, judge, type Verdict } from "./table.ts";

interface Case {
  readonly id: string;
  readonly feature: string;
  /** `[tag, attributes, ...children]`; an attribute `p` marks the probed element. */
  readonly tree: readonly unknown[];
  readonly value: number;
  readonly css?: string;
  readonly customVariants?: Record<string, string>;
  readonly measure?: string;
  readonly action?: string;
  readonly at?: number;
  readonly scheme?: string;
}

/** The visible part of this ruler is the probed element's width. */
const RULER = "r".repeat(90);

function element(tree: readonly unknown[], css: string, key: number): ReactNode {
  const [tag, attributes, ...kids] = tree;
  if (typeof tag !== "string") throw new TypeError("a case element needs a tag");
  const { class: classes, p, bare, style, ...rest } = isRecord(attributes) ? attributes : {};
  // A one-letter marker class that no rule mentions says nothing about the case.
  const className = (typeof classes === "string" ? classes : "")
    .split(" ")
    .filter((token) => token !== "" && (token.length > 1 || css.includes(`.${token}`)))
    .join(" ");
  const own = isRecord(style) ? style : {};
  const probed = p
    ? { style: { overflow: "hidden", whiteSpace: "nowrap", ...own } }
    : style
      ? { style: own }
      : {};
  const children = kids.map((kid, index) =>
    Array.isArray(kid) ? element(kid, css, index) : typeof kid === "string" ? kid : null,
  );
  // On a line of its own: a focused child after it would scroll it, in a browser as well.
  const ruler = createElement("div", { key: "ruler" }, RULER);
  return createElement(
    tag,
    { key, ...rest, ...(className ? { className } : {}), ...probed },
    ...(p && !bare ? [kids.some(Array.isArray) ? ruler : RULER] : []),
    ...children,
  );
}

/** What the frame says about the probed element, in the unit Chrome's value is stored in. */
function read(frame: string, measure: string | undefined): number | null {
  const line = frame.split("\n").find((text) => /r/iu.test(text)) ?? "";
  const run = /r+/iu.exec(line)?.[0] ?? "";
  if (measure === "left" || measure === "margin") return run === "" ? null : line.indexOf(run);
  if (measure === "upper") return run.includes("R") ? 1 : 0;
  return run.length;
}

async function interact(view: RenderResult, entry: Case): Promise<void> {
  if (entry.action === "hover") await view.user.hover(view.getByText(/r{3,}/u));
  if (entry.action === "tab" && read(view.frame(), entry.measure) !== 20)
    await view.user.keyboard("{Tab}");
  if (entry.at) await view.user.advanceTime(entry.at);
}

async function verdict(entry: Case): Promise<Verdict> {
  const { id, feature, value, css = "", customVariants } = entry;
  const colorScheme = entry.scheme === "dark" ? "dark" : "light";
  let view;
  try {
    view = await render(createElement("div", null, element(entry.tree, css, 0)), {
      columns: 80,
      rows: 24,
      tailwind: { ...(css ? { theme: css } : {}), ...(customVariants ? { customVariants } : {}) },
      styleEnvironment: { colorScheme },
    });
    await interact(view, entry);
    return { id, feature, pass: read(view.frame(), entry.measure) === value };
  } catch (error) {
    // A refused stylesheet or a failed render is a case the browser draws and SyTUI does not.
    return failedCase(id, feature, error);
  } finally {
    await view?.unmount();
  }
}

describe("Chrome comparison", () => {
  it("hand-written CSS and Tailwind cases resolve as in Chrome, apart from the known failures", async () => {
    const verdicts: Verdict[] = [];
    const stored: readonly Case[] = cases;
    for (const entry of stored) verdicts.push(await verdict(entry));
    const { failing, known } = judge("css", verdicts);
    expect(failing).toEqual(known);
  }, 300_000);
});
