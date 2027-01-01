import type {
  InputInteractionArtifactSnapshot,
  NativeAppliedCommit,
  NativeGeometryPlacement,
} from "../host/index.ts";
import type { StyleEnvironment } from "../public-types-style.ts";
import type { DirectInstance } from "../react/index.ts";
import { startCleaner, textCleaner, type TextCleaner } from "./elements-text.ts";
import type { ConsoleAppView } from "./port.ts";

export type Instance = Readonly<DirectInstance>;
type Accessibility = InputInteractionArtifactSnapshot["accessibility"];

/** One element of the page: what the app wrote and where the last frame put it. */
export interface PageElement {
  readonly id: string;
  readonly instance: Instance;
  readonly placement: NativeGeometryPlacement;
  /** The nearest ancestor that is on the page too. */
  readonly parent: PageElement | null;
}

/** The page as one frame shows it, in page order. */
export interface Page {
  readonly view: ConsoleAppView;
  readonly commit: NativeAppliedCommit;
  readonly elements: readonly PageElement[];
  readonly byId: ReadonlyMap<string, PageElement>;
  readonly accessibility: ReadonlyMap<string, Accessibility["nodes"][number]>;
  readonly focused: string | null;
  readonly clean: TextCleaner;
  /** For text that can be very long: looks only at the start that is shown. */
  readonly cleanStart: TextCleaner;
  /** What the password fields hold: for the pieces of text `clean` cannot see as a whole. */
  readonly masked: readonly string[];
  /** What the app knows of its terminal: null before it started. */
  readonly environment: StyleEnvironment | null;
}

const RAW_TEXT = "#text";

/** A piece of raw text, the tree's root and a theme scope are no elements of their own. */
export const isPageElement = ({ type, kind }: Instance): boolean =>
  !type.startsWith("#") && kind !== "scope";

/** Reads the page of `commit`. */
export function readPage(
  view: ConsoleAppView,
  commit: NativeAppliedCommit,
  environment: StyleEnvironment | null,
): Page {
  const { direct } = view;
  const placed = new Map<string, readonly [Instance, NativeGeometryPlacement]>();
  for (const placement of commit.geometry?.placements ?? []) {
    const instance = direct.elementOf(BigInt(placement.node));
    if (instance !== undefined && isPageElement(instance)) {
      placed.set(placement.node, [instance, placement]);
    }
  }
  const byId = new Map<string, PageElement>();
  const add = (id: string): PageElement | null => {
    const known = byId.get(id);
    if (known !== undefined) return known;
    const found = placed.get(id);
    if (found === undefined) return null;
    const [instance, placement] = found;
    let parent: PageElement | null = null;
    for (let up = instance.parent; up !== null && parent === null; up = up.parent) {
      parent = add(idOf(up));
    }
    const element = { id, instance, placement, parent };
    byId.set(id, element);
    return element;
  };
  for (const id of placed.keys()) add(id);
  const masked = maskedValues(view);
  const accessibility = view.artifacts()?.accessibility;
  return {
    view,
    commit,
    elements: [...byId.values()],
    byId,
    accessibility: new Map(accessibility?.nodes.map((node) => [node.id, node])),
    focused: accessibility?.focusedNodeId ?? null,
    clean: textCleaner(masked),
    cleanStart: startCleaner(masked),
    masked,
    environment,
  };
}

export const idOf = (instance: Instance): string => instance.handle.node.toString(10);

/** The text written directly in an element, not what its child elements hold; null without any. */
export function ownText(instance: Instance): string | null {
  // What a field shows is its value, or bullets, or its placeholder.
  if (instance.kind === "input") return null;
  if (instance.text !== null) return instance.text;
  const texts = instance.children.filter(({ type, hidden }) => type === RAW_TEXT && !hidden);
  return texts.length === 0 ? null : texts.map(({ text }) => text ?? "").join("");
}

/** All that an element or a field was given to show; null for a hidden value and without any. */
export function writtenText({ direct }: ConsoleAppView, node: bigint): string | null {
  const instance = direct.elementOf(node);
  if (instance === undefined) return null;
  const text = ownText(instance) ?? direct.events.fields?.field(node)?.value ?? "";
  return text === "" ? null : text;
}

/** Whether a field hides what is typed. */
export function isMasked({ kind, props }: Instance): boolean {
  return kind === "input" && props.inputMask === true;
}

/** What the password fields hold, or held at the last frame: only to take it out of other text. */
export const maskedValues = (view: ConsoleAppView): readonly string[] =>
  view.direct.events.fields?.hiddenValues() ?? [];
