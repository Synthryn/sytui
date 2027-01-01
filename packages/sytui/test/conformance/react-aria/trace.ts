import * as React from "react";
import * as S from "../../../src/index.ts";
import { probeOf } from "../../../src/testing-usable.ts";
import { render, type RenderResult } from "../../../src/testing.ts";
import type { SytuiAccessibilityNode } from "../../../src/public-types-frame.ts";
import { scenarios, type Scenario } from "./scenarios.mjs";

/** One recorded state: what the handlers reported and what assistive technology would be told. */
export interface State {
  readonly step: string;
  readonly log: readonly string[];
  /** `role|name` of the focused node, or `none` when nothing with a role has focus. */
  readonly focus: string;
  readonly err?: readonly string[];
  readonly sel: readonly string[];
  readonly chk: readonly string[];
  readonly exp: readonly string[];
  readonly val: readonly string[];
  readonly open: readonly string[];
}

const SIZE = { columns: 70, rows: 24 };
/** Time that passes after each step, for what a component does a little later. */
const SETTLE_MS = 90;
const FIELDS = new Set(["textbox", "searchbox", "spinbutton", "combobox", "slider"]);
const POPUPS = new Set(["dialog", "alertdialog", "menu", "tooltip"]);
/** The roles a reference name may stand for: the browser and SyTUI name some elements differently. */
const ROLES: Readonly<Record<string, readonly string[]>> = {
  row: ["row", "treeitem", "option", "listitem"],
  button: ["button", "combobox"],
  radio: ["radio", "button"],
};

type Node = SytuiAccessibilityNode;

function snapshotOf(view: RenderResult) {
  const accessibility = probeOf(view).committed()?.accessibility;
  return {
    nodes: accessibility?.nodes ?? [],
    lines: accessibility?.textualProjection ?? [],
    focused: accessibility?.focusedNodeId ?? null,
  };
}

/** A table row is named by its first data cell, as the reference names it. */
function nameOf(node: Node, nodes: readonly Node[]): string {
  if (node.role !== "row") return node.name;
  const cell = nodes.find(
    (n) =>
      n.parentId === node.id && n.role === "gridcell" && !/^(✓|Select.*)?$/u.test(n.name.trim()),
  );
  return cell?.name ?? node.name;
}

function stateOf(view: RenderResult, step: string, log: readonly string[]): State {
  const { nodes, lines, focused } = snapshotOf(view);
  const named = (list: readonly Node[]): string[] => list.map((n) => nameOf(n, nodes));
  let node = nodes.find((n) => n.id === focused);
  const virtual = node?.state.activeDescendant;
  if (virtual !== undefined) node = nodes.find((n) => n.id === virtual) ?? node;
  return {
    step,
    log,
    focus: node === undefined ? "none" : `${node.role}|${nameOf(node, nodes)}`,
    // A status has no name; it is read by what it holds.
    err: nodes
      .filter((n) => n.role === "status")
      .map((n) => lines.find((line) => line.nodeId === n.id)?.text ?? ""),
    sel: named(nodes.filter((n) => n.state.selected)),
    // The selection checkboxes a table adds by itself repeat the row state.
    chk: named(
      nodes.filter(
        (n) =>
          (n.state.checked === true || n.state.pressed === true) && !n.name.startsWith("Select "),
      ),
    ),
    exp: nodes.filter((n) => n.state.expanded === true).map((n) => n.name),
    val: nodes
      .filter((n) => FIELDS.has(n.role) && n.value !== null && n.value !== undefined)
      .map((n) => `${n.role}|${n.name}=${String(n.value)}`),
    open: [...new Set(nodes.filter((n) => POPUPS.has(n.role)).map((n) => n.role))],
  };
}

function cellOfElement(
  view: RenderResult,
  role: string,
  name: string,
): { column: number; row: number } {
  const { nodes } = snapshotOf(view);
  for (const candidate of ROLES[role] ?? [role]) {
    const node = nodes.find((n) => n.role === candidate && nameOf(n, nodes) === name);
    if (node === undefined) continue;
    const found = view.queryAllByRole(node.role).find((handle) => handle.nodeId === node.id);
    if (found?.column !== null && found?.column !== undefined && found.row !== null) {
      return { column: found.column, row: found.row };
    }
  }
  const text = view.getByText(name);
  if (text.column === null || text.row === null) throw new Error(`no visible ${role} "${name}"`);
  return { column: text.column, row: text.row };
}

async function pointerStep(view: RenderResult, step: string): Promise<void> {
  const [verb = "", role = "", name = ""] = step.split(":");
  const [kind, modifier] = verb.slice(1).split("+");
  const at = cellOfElement(view, role, name);
  if (kind === "hover") return view.user.pointer({ ...at, action: "move" });
  await view.user.pointer({
    ...at,
    clickCount: kind === "dblclick" ? 2 : 1,
    ...(modifier === "shift" || modifier === "ctrl" ? { modifiers: [modifier] } : {}),
  });
}

async function focusStep(view: RenderResult, name: string): Promise<void> {
  for (let presses = 0; presses < 12; presses += 1) {
    if (stateOf(view, "", []).focus.split("|")[1] === name) return;
    await view.user.keyboard("{Tab}");
  }
}

/**
 * At start the first stop has focus. A field shows it already; anything else does after one Tab,
 * which moves nothing.
 */
async function focusFirstStep(view: RenderResult): Promise<void> {
  const { focus, val } = stateOf(view, "", []);
  if (val.some((value) => value.startsWith(`${focus}=`))) return;
  await view.user.keyboard("{Tab}");
}

async function act(view: RenderResult, step: string): Promise<void> {
  if (step === "@focus-first") return focusFirstStep(view);
  if (step === "@clear") return view.user.keyboard("{Ctrl+u}");
  // Ctrl+Shift+A as the Kitty keyboard protocol sends it.
  if (step === "@selectall") return view.user.feed("\u001b[97;6u");
  if (step.startsWith("@wait:")) return view.user.advanceTime(Number(step.slice(6)));
  if (/^@(click|dblclick|hover)[+:]/u.test(step)) return pointerStep(view, step);
  if (step === "@clickcorner") {
    return view.user.pointer({ column: SIZE.columns - 1, row: SIZE.rows - 1 });
  }
  if (step.startsWith("@focus:")) return focusStep(view, step.split(":")[2] ?? "");
  if (step.startsWith("@clickchar:")) {
    const [, text = "", index = "0"] = step.split(":");
    const lines = view.frame().split("\n");
    const row = lines.findIndex((line) => line.includes(text));
    const column = (lines[row]?.indexOf(text) ?? 0) + Number(index);
    return view.user.pointer({ column, row });
  }
  return view.user.keyboard(step);
}

/** Mounts one scenario and records its state after the mount and after every step. */
async function record(scenario: Scenario, log: string[]): Promise<State[]> {
  const view = await render(scenario.make(), SIZE);
  let taken = 0;
  const take = (step: string): State => {
    const fresh = log.slice(taken);
    taken = log.length;
    return stateOf(view, step, fresh);
  };
  try {
    await view.user.advanceTime(SETTLE_MS);
    const states = [take("(mount)")];
    for (const step of scenario.steps) {
      try {
        await act(view, step);
      } catch (cause: unknown) {
        // A step SyTUI cannot take is a divergence of its own, named in the state.
        log.push(
          `ERROR ${String(cause instanceof Error ? cause.message : cause).split("\n")[0] ?? ""}`,
        );
      }
      await view.user.advanceTime(SETTLE_MS);
      states.push(take(step));
    }
    return states;
  } finally {
    await view.unmount();
  }
}

export function suiteScenarios(suite: "components" | "forms"): {
  readonly names: readonly string[];
  readonly run: (name: string) => Promise<State[]>;
} {
  const names = scenarios(suite, S, React, []).map((scenario) => scenario.name);
  return {
    names,
    run: async (name) => {
      const log: string[] = [];
      const scenario = scenarios(suite, S, React, log).find((s) => s.name === name);
      if (scenario === undefined) throw new Error(`no scenario ${name}`);
      return record(scenario, log);
    },
  };
}
