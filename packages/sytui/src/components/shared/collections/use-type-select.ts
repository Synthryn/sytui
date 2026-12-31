import { startTimer, type RestartableTimer } from "../../../runtime/timers.ts";
import { useEffect, useRef } from "react";
import type { Key } from "react-stately";
import type { KeyboardEvent } from "../events.ts";
import { hasPrimaryModifier } from "./modifiers.ts";
import type { KeyboardDelegate } from "./keyboard-delegate.ts";

/** How long a pause ends the typed prefix. */
const TYPE_SELECT_TIMEOUT_MS = 1000;
/**
 * Where the prefix stops growing: no name needs more to be found. A long paste can arrive as single
 * keys, and comparing all of it with every item at each of them blocks the app for seconds.
 */
const MAX_PREFIX_LENGTH = 256;

export interface UseTypeSelectProps {
  keyboardDelegate: KeyboardDelegate;
  selectionManager: {
    readonly focusedKey: Key | null;
    setFocusedKey(key: Key | null): void;
  };
  /** A Space no item's text goes on with ends the search and presses, instead of joining it. */
  unmatchedSpacePresses?: boolean | undefined;
  /** Called with the key typeahead moved focus to. */
  onTypeSelect?: ((key: Key) => void) | undefined;
}

export interface TypeSelectResult {
  /**
   * Feed key events to it (from `useKeyboard`): returns whether the key was typeahead's. A key
   * that was not is left to run on. A Space typed within a second of a letter is
   * typeahead's, not a press.
   */
  typeSelectProps: { onKeyDown?: (event: KeyboardEvent) => boolean };
}

/** The character a key stroke types, if it types one (printable keys arrive as `text`). */
function characterOf(event: KeyboardEvent): string | null {
  const text = event.text ?? (event.key.length === 1 ? event.key : null);
  return text !== null && text.length > 0 && !/\p{Cc}/u.test(text) ? text : null;
}

/**
 * Typeahead: typed characters accumulate into a prefix that expires after a second of silence,
 * and focus moves to the next item whose text starts with it (the whole collection is searched
 * when nothing after the focused item matches). The first 256 characters decide; more belong to the
 * same search and change nothing. Nothing happens without `keyboardDelegate.getKeyForSearch`.
 */
export function useTypeSelect(props: UseTypeSelectProps): TypeSelectResult {
  const { keyboardDelegate, selectionManager, onTypeSelect } = props;
  const search = useRef<{ text: string; key: Key | null; timer: RestartableTimer | undefined }>({
    text: "",
    key: null,
    timer: undefined,
  });
  useEffect(
    () => () => {
      search.current.timer?.cancel();
      search.current.timer = undefined;
    },
    [],
  );
  if (keyboardDelegate.getKeyForSearch === undefined) return { typeSelectProps: {} };
  const onKeyDown = (event: KeyboardEvent): boolean => {
    const character = characterOf(event);
    const state = search.current;
    if (
      character === null ||
      event.target.kind === "input" ||
      hasPrimaryModifier(event.modifiers) ||
      // A leading space is a press, not a search.
      (state.text.length === 0 && character === " ")
    ) {
      return false;
    }
    const grows = state.text.length < MAX_PREFIX_LENGTH;
    const text = grows ? state.text + character : state.text;
    const key = grows
      ? (keyboardDelegate.getKeyForSearch?.(text, selectionManager.focusedKey) ??
        keyboardDelegate.getKeyForSearch?.(text) ??
        null)
      : state.key;
    // In a list a Space inside a search is part of it, as in a browser, whether or not an item goes on.
    if (character === " ") {
      if (key === null && props.unmatchedSpacePresses === true) {
        state.text = "";
        state.timer?.cancel();
        state.timer = undefined;
        return false;
      }
      event.preventDefault();
    }
    state.text = text;
    state.key = key;
    if (grows && key !== null) {
      selectionManager.setFocusedKey(key);
      onTypeSelect?.(key);
    }
    if (state.timer === undefined) {
      state.timer = startTimer(() => {
        state.text = "";
        state.timer = undefined;
      }, TYPE_SELECT_TIMEOUT_MS);
    } else {
      state.timer.restart();
    }
    return true;
  };
  return { typeSelectProps: { onKeyDown } };
}
