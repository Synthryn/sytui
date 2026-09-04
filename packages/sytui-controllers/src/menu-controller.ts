import {
  failure,
  invalidInput,
  success,
  type ControllerInput,
  type ControllerItem,
  type ControllerResult,
  MAX_TEXT_LENGTH,
} from "./shared.ts";
import type { SelectionDispatch, SelectionSnapshot } from "./selection.ts";

interface MenuDispatchOwner {
  readonly snapshot: SelectionSnapshot;
  focus(itemId: string): ControllerResult<SelectionSnapshot>;
}

export interface MenuDispatchResult {
  readonly query: string;
  readonly result: ControllerResult<SelectionDispatch>;
}

export function dispatchMenuInput(
  owner: MenuDispatchOwner,
  input: ControllerInput,
  query: string,
  fallback: () => ControllerResult<SelectionDispatch>,
): MenuDispatchResult {
  const text = menuTypeaheadText(input);
  if (text === null) return { query: "", result: fallback() };
  if (!isPrintableMenuQuery(text)) {
    return {
      query: "",
      result: failure(invalidInput("menu.typeahead", "invalid", "bounded printable text")),
    };
  }
  const nextQuery = `${query}${text}`.toLowerCase();
  const index = menuTypeaheadIndex(owner.snapshot.items, owner.snapshot.activeIndex, nextQuery);
  const fallbackIndex =
    index < 0 ? menuTypeaheadIndex(owner.snapshot.items, owner.snapshot.activeIndex, text) : index;
  const effectiveQuery = index < 0 ? text : nextQuery;
  const item = owner.snapshot.items[fallbackIndex];
  if (item === undefined) return { query: effectiveQuery, result: unchanged(owner.snapshot) };
  const previousRevision = owner.snapshot.revision;
  const focused = owner.focus(item.id);
  if (!focused.ok) return { query: effectiveQuery, result: failure(focused.error) };
  return {
    query: effectiveQuery,
    result: success(
      Object.freeze({
        commandId: "menu.typeahead",
        changed: focused.value.revision !== previousRevision,
        activated: false,
        snapshot: focused.value,
      }),
    ),
  };
}

function menuTypeaheadText(input: ControllerInput): string | undefined | null {
  if (input.kind === "command") return input.commandId === "menu.typeahead" ? input.text : null;
  if (input.kind !== "keyboard") return null;
  if (
    input.modifiers?.some(
      (modifier) => modifier === "alt" || modifier === "control" || modifier === "meta",
    ) === true ||
    input.key.toLowerCase() === "j" ||
    input.key.toLowerCase() === "k" ||
    input.key === " " ||
    !isPrintableMenuKey(input.key)
  ) {
    return null;
  }
  return input.key;
}

function unchanged(snapshot: SelectionSnapshot): ControllerResult<SelectionDispatch> {
  return success(
    Object.freeze({
      commandId: "menu.typeahead",
      changed: false,
      activated: false,
      snapshot,
    }),
  );
}

function menuTypeaheadIndex(
  items: readonly ControllerItem[],
  currentIndex: number,
  query: string,
): number {
  if (items.length === 0 || query.length === 0) return -1;
  const start = currentIndex < 0 || currentIndex >= items.length ? -1 : currentIndex;
  for (let offset = 1; offset <= items.length; offset += 1) {
    const index = (start + offset) % items.length;
    const item = items[index];
    if (
      item !== undefined &&
      item.disabled !== true &&
      item.label.toLowerCase().startsWith(query)
    ) {
      return index;
    }
  }
  return -1;
}

function isPrintableMenuQuery(value: string | undefined): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_TEXT_LENGTH) {
    return false;
  }
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f)) return false;
  }
  return true;
}

function isPrintableMenuKey(value: string | undefined): value is string {
  if (!isPrintableMenuQuery(value)) return false;
  const codePoint = value.codePointAt(0);
  return codePoint !== undefined && value.length === (codePoint > 0xffff ? 2 : 1);
}
