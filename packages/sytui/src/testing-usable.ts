import type { SytuiFrameAccessibility } from "./facade-types.ts";
import type { SytuiAccessibilityNode } from "./public-types-frame.ts";
import type { RenderResult } from "./testing.ts";
import type { VirtualCell, VirtualScreenSnapshot } from "./testing-virtual-screen.ts";

/** What the check reads of a rendered view beyond its public queries. */
export interface UsableProbe {
  readonly committed: () => SytuiFrameAccessibility | null;
  readonly screen: () => VirtualScreenSnapshot;
  readonly leftOutOfTabOrder: (nodeId: string) => boolean;
  readonly namedByAria: (nodeId: string) => boolean;
}

const probes = new WeakMap<RenderResult, UsableProbe>();

export function registerUsableProbe(view: RenderResult, probe: UsableProbe): void {
  probes.set(view, probe);
}

/** The probe of a view `render` returned. */
export function probeOf(view: RenderResult): UsableProbe {
  const probe = probes.get(view);
  if (probe === undefined) throw new Error("probeOf: not a view that render() returned");
  return probe;
}

type Role = SytuiAccessibilityNode["role"];
type Bounds = NonNullable<SytuiAccessibilityNode["bounds"]>;

/** Roles a user operates. */
const CONTROLS: ReadonlySet<Role> = new Set<Role>([
  "button",
  "checkbox",
  "combobox",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "treeitem",
]);
/** Roles whose accessible name is the label they draw. */
const LABELLED: ReadonlySet<Role> = new Set<Role>([
  "button",
  "checkbox",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "switch",
  "tab",
  "treeitem",
]);
/** Containers that take one tab stop; the arrow keys move between their controls. */
const COMPOSITES: ReadonlySet<Role> = new Set<Role>([
  "grid",
  "listbox",
  "menu",
  "radiogroup",
  "tablist",
  "toolbar",
  "tree",
]);
/** Long enough for focus transitions to end. */
const SETTLE_MS = 1000;
/** Borders and ring sides beside a label are not part of it. */
const LINE_GLYPHS = /[│┃┆┇┊┋║▐▌▄▀\u{E0B4}\u{E0B6}─━╭╮╰╯┌┐└┘]/gu;

interface Shot {
  readonly focused: string | null;
  readonly nodes: ReadonlyMap<string, SytuiAccessibilityNode>;
  readonly screen: VirtualScreenSnapshot;
}

function shoot(probe: UsableProbe): Shot {
  const frame = probe.committed();
  if (frame === null) throw new Error("expectUsable: nothing has been drawn");
  return {
    focused: frame.accessibility.focusedNodeId,
    nodes: new Map(frame.accessibility.nodes.map((node) => [node.id, node])),
    screen: probe.screen(),
  };
}

function ancestors(shot: Shot, node: SytuiAccessibilityNode): SytuiAccessibilityNode[] {
  const found: SytuiAccessibilityNode[] = [];
  for (let id = node.parentId; id !== null; id = found.at(-1)?.parentId ?? null) {
    const parent = shot.nodes.get(id);
    if (parent === undefined) break;
    found.push(parent);
  }
  return found;
}

/** The enabled controls of a shot; under a modal dialog, only those inside it. */
function controls(shot: Shot): SytuiAccessibilityNode[] {
  const nodes = [...shot.nodes.values()];
  const modal = nodes.findLast(
    (node) => (node.role === "dialog" || node.role === "alertdialog") && node.state.modal === true,
  );
  return nodes.filter(
    (node) =>
      CONTROLS.has(node.role) &&
      !node.state.disabled &&
      (modal === undefined || ancestors(shot, node).some((parent) => parent === modal)),
  );
}

/** Press Tab round the whole screen; one shot before it and one per control that took focus. */
async function tabThrough(view: RenderResult, probe: UsableProbe): Promise<Shot[]> {
  await view.user.advanceTime(SETTLE_MS);
  const shots = [shoot(probe)];
  const seen = new Set<string | null>();
  // Each Tab depends on where the last one left the focus.
  const step = async (left: number): Promise<void> => {
    if (left === 0) return;
    await view.user.keyboard("{Tab}");
    await view.user.advanceTime(SETTLE_MS);
    const shot = shoot(probe);
    if (seen.has(shot.focused)) return;
    seen.add(shot.focused);
    shots.push(shot);
    await step(left - 1);
  };
  await step((shots[0]?.nodes.size ?? 0) + 1);
  return shots;
}

function reachable(
  node: SytuiAccessibilityNode,
  shot: Shot,
  reached: ReadonlySet<string>,
): boolean {
  if (reached.has(node.id)) return true;
  const composite = ancestors(shot, node).find((parent) => COMPOSITES.has(parent.role));
  if (composite === undefined) return false;
  return (
    reached.has(composite.id) ||
    [...reached].some((id) => {
      const other = shot.nodes.get(id);
      return other !== undefined && ancestors(shot, other).some((parent) => parent === composite);
    })
  );
}

function contains(bounds: Bounds, column: number, row: number): boolean {
  return (
    column >= bounds.column &&
    column < bounds.column + bounds.width &&
    row >= bounds.row &&
    row < bounds.row + bounds.height
  );
}

function sameCell(left: VirtualCell | undefined, right: VirtualCell | undefined): boolean {
  return (
    left?.text === right?.text &&
    left?.foreground === right?.foreground &&
    left?.background === right?.background &&
    left?.inverse === right?.inverse &&
    left?.bold === right?.bold &&
    left?.dim === right?.dim &&
    left?.italic === right?.italic &&
    left?.underline === right?.underline
  );
}

/** The box and the cells around it, where rings are drawn. */
function outset({ column, row, width, height, coordinateSpace }: Bounds): Bounds {
  return {
    column: column - 1,
    row: row - 1,
    width: width + 2,
    height: height + 2,
    coordinateSpace,
  };
}

/**
 * Whether a cell of the control, or one beside it, differs with focus. A cell outside it that also
 * borders the control with the focus in `rest` could have lost that one's ring, so it does not count.
 */
function focusShows(id: string, focused: Shot, rest: Shot): boolean {
  const on = focused.nodes.get(id)?.bounds;
  const off = rest.nodes.get(id)?.bounds;
  if (on === undefined || on === null || off === undefined || off === null) return true;
  const { cursor } = focused.screen;
  if (cursor.visible && contains(on, cursor.column, cursor.row)) return true;
  const other = rest.focused === null ? null : (rest.nodes.get(rest.focused)?.bounds ?? null);
  const otherRing = other === null ? null : outset(other);
  for (let row = -1; row <= on.height; row += 1) {
    for (let column = -1; column <= on.width; column += 1) {
      const at = { column: off.column + column, row: off.row + row };
      const inside = contains(off, at.column, at.row);
      if (!inside && otherRing !== null && contains(otherRing, at.column, at.row)) continue;
      const now = focused.screen.cells[on.row + row]?.[on.column + column];
      const before = rest.screen.cells[at.row]?.[at.column];
      if (!sameCell(now, before)) return true;
    }
  }
  return false;
}

/** The label the box shows, when it is only a part of `name`. */
function cutLabel(
  node: SytuiAccessibilityNode,
  screen: VirtualScreenSnapshot,
  aria: boolean,
): string | null {
  const { bounds } = node;
  if (bounds === null || !LABELLED.has(node.role)) return null;
  let touchesEdge = false;
  const lines = screen.cells.slice(bounds.row, bounds.row + bounds.height).map((cells) => {
    const line = cells
      .slice(bounds.column, bounds.column + bounds.width)
      .map((cell) => cell.text)
      .join("")
      .replace(LINE_GLYPHS, " ");
    touchesEdge ||= /^\S|\S$/u.test(line);
    return line.trim();
  });
  const shown = lines.join(" ").trim();
  const name = node.name.replace(/\s+/gu, "");
  const squeezed = shown.replace(/\s+/gu, "");
  if (squeezed.includes(name)) return null;
  // Without ARIA the name is the drawn text, so showing a part of it is a cut. Beside an ARIA name
  // a short label has room around it, so only one that runs into the box's edge is cut.
  // A wrapped label can lose a part of every line.
  const partial = lines.every((line) => name.includes(line.replace(/\s+/gu, "")));
  const clipped = (!aria || touchesEdge) && squeezed.length > 1 && partial;
  const ellipsis = squeezed.indexOf("…");
  const shortened = ellipsis > 0 && name.startsWith(squeezed.slice(0, ellipsis));
  return clipped || shortened ? shown : null;
}

function describe(node: SytuiAccessibilityNode): string {
  return `${node.role} ${JSON.stringify(node.name)}`;
}

/**
 * Fail when a user could not use the screen: a control that Tab (with the arrow keys inside lists,
 * menus, tabs, radio groups, toolbars, trees and grids) cannot reach, one that takes the focus off
 * screen or looks the same with and without it, or a label that is cut off. `excludeFromTabOrder` and `tabIndex={-1}` are
 * taken as meant. It presses Tab through the whole screen, so the focus ends elsewhere than it
 * began. The look without focus needs a second place for the focus, or none at the start.
 */
export async function expectUsable(view: RenderResult): Promise<void> {
  const probe = probes.get(view);
  if (probe === undefined) throw new TypeError("expectUsable: pass what render() returned");
  const shots = await tabThrough(view, probe);
  // Focus the app placed itself may draw no ring, as in a browser: only what Tab reached is judged.
  const tabbed = shots.slice(1);
  const reached = new Set(shots.flatMap((shot) => (shot.focused === null ? [] : [shot.focused])));
  const faults = new Set<string>();
  for (const shot of shots) {
    for (const node of controls(shot)) {
      const label = cutLabel(node, shot.screen, probe.namedByAria(node.id));
      if (label !== null) {
        faults.add(`${describe(node)}: the label is cut off, the screen shows "${label}"`);
      }
      if (!probe.leftOutOfTabOrder(node.id) && !reachable(node, shot, reached)) {
        faults.add(`${describe(node)}: cannot be reached with the keyboard`);
      }
    }
  }
  for (const shot of tabbed) {
    const node = shot.focused === null ? undefined : shot.nodes.get(shot.focused);
    if (node === undefined || !CONTROLS.has(node.role)) continue;
    if (node.bounds === null) {
      faults.add(`${describe(node)}: takes the focus where it cannot be seen`);
      continue;
    }
    const rest = shots.find((other) => other.focused !== node.id && other.nodes.has(node.id));
    if (rest !== undefined && !focusShows(node.id, shot, rest)) {
      faults.add(`${describe(node)}: looks the same with and without focus`);
    }
  }
  if (faults.size > 0) {
    throw new Error(`expectUsable:\n${[...faults].map((fault) => `- ${fault}`).join("\n")}`);
  }
}
