/** Variants turn on and off where Chrome turns them on and off. */
import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { render, type RenderResult } from "../src/testing.ts";
import CHROME from "./fixtures/variant-chrome.json" with { type: "json" };
import {
  CASES,
  type Environment,
  type Op,
  type Tree,
  type VariantCase,
} from "./fixtures/variant-cases.ts";

/** Readings that differ from Chrome, each with the reason it does. */
const ARIA_IS_STATE = "a terminal has no DOM state, so the ARIA value is the state";
const NO_CONSTRAINTS = "there is no constraint validation: validity is what the app publishes";
const UNANSWERED_SUPPORTS = "@supports is answered only for features the engine knows";
const DIFFERENCES: Readonly<Record<string, readonly [string, string]>> = {
  "required · input aria-required (not CSS)": [".x.", ARIA_IS_STATE],
  "invalid · input aria-invalid (not CSS)": [".x.", ARIA_IS_STATE],
  "user-invalid · input aria-invalid (not CSS)": [".x.", ARIA_IS_STATE],
  "user-valid · input aria-invalid=false (not CSS)": [".x.", ARIA_IS_STATE],
  "checked · role=checkbox aria-checked (not CSS)": [".x.", ARIA_IS_STATE],
  "peer-invalid · aria-invalid peer (not CSS)": [".x.", ARIA_IS_STATE],
  "open · aria-expanded (not CSS)": [".x.", ARIA_IS_STATE],
  "invalid · input pattern mismatch": ["...", NO_CONSTRAINTS],
  "valid · input, no constraint": ["...", NO_CONSTRAINTS],
  "valid · input aria-invalid=false (not CSS)": [".x.", NO_CONSTRAINTS],
  "first-of-type": ["...", "element types are not tracked"],
  "[&>span]": [".", "type selectors are refused"],
  "supports-grid": [".", UNANSWERED_SUPPORTS],
  "supports-backdrop-filter": [".", UNANSWERED_SUPPORTS],
  "supports-[backdrop-filter]": [".", UNANSWERED_SUPPORTS],
  "supports-[backdrop-filter:blur(1px)]": [".", UNANSWERED_SUPPORTS],
  "contrast-more": ["..", "NO_COLOR, which asks for more contrast, also removes the red"],
  "in-hover": [".xx", "Chrome's page body is hovered before any element is"],
};

function element(tree: Tree, key: number): ReactNode {
  if (typeof tree === "string") return tree;
  const [tag, props, ...rest] = tree;
  return createElement(tag, { ...props, key }, ...rest.map(element));
}

const RED = 196; // #ff0000 in the 256 colours the test terminal reports

/** `x` when the element holding "TT" is red, `o` when something else is, `.` when nothing is. */
function reading(view: RenderResult, columns: number, rows: number): string {
  let any = false;
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const cell = view.cellAt(column, row);
      if (cell.background !== RED) continue;
      any = true;
      if (cell.text === "T") return "x";
    }
  }
  return any ? "o" : ".";
}

async function mount(tree: Tree, environment: Environment): Promise<RenderResult> {
  return render(element(tree, 0), { columns: 80, rows: 12, ...environment });
}

async function apply(view: RenderResult, testCase: VariantCase, op: Op): Promise<void> {
  switch (op[0]) {
    case "set":
      return view.rerender(element(testCase.tree(op[1]), 0));
    case "tab":
      return view.user.keyboard("{Tab}");
    case "shifttab":
      return view.user.keyboard("{Shift+Tab}");
    case "hover":
    case "click":
    case "down":
    case "up": {
      const target = op[1].startsWith("button:")
        ? view.getByRole("button", { name: op[1].slice(7) })
        : view.getByText(op[1]);
      if (op[0] === "hover") return view.user.hover(target);
      if (op[0] === "click") return view.user.press(target);
      return view.user.pointer({ target, action: op[0] });
    }
  }
}

async function readings(testCase: VariantCase): Promise<string> {
  let seen = "";
  for (const environment of testCase.environments ?? []) {
    const view = await mount(testCase.tree(false), environment);
    seen += reading(view, environment.columns ?? 80, environment.rows ?? 12);
    await view.unmount();
  }
  if (testCase.phases === undefined) return seen;
  const columns = testCase.columns ?? 80;
  const view = await mount(testCase.tree(false), { columns });
  // Chrome starts with the button "ZZ" focused; the first Tab reaches it.
  if (view.queryByText("ZZ") !== null) await view.user.keyboard("{Tab}");
  for (const ops of testCase.phases) {
    for (const op of ops) await apply(view, testCase, op);
    seen += reading(view, columns, 12);
  }
  await view.unmount();
  return seen;
}

function expected(id: string): string {
  const chrome: Readonly<Record<string, string>> = CHROME;
  // `-` is an environment Chrome cannot be put in: the variant must stay off.
  const answer = (chrome[id] ?? "").replaceAll("-", ".");
  // Chrome's value text is no element, so a red field reads as `o` there.
  return (
    DIFFERENCES[id]?.[0] ??
    (/· input(?! type=checkbox)/u.test(id) ? answer.replaceAll("o", "x") : answer)
  );
}

describe("variant parity with Chrome", () => {
  it("has Chrome's answer for every case", () => {
    expect(CASES.map((testCase) => testCase.id).toSorted()).toEqual(Object.keys(CHROME).toSorted());
  });

  it.each(CASES.map((testCase) => [testCase.id, testCase] as const))("%s", async (id, testCase) => {
    expect(await readings(testCase)).toBe(expected(id));
  });
});
