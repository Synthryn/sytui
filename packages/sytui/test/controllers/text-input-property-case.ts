import { graphemeSegments, TextInputController } from "../../src/controllers/index.ts";

function dispatch(controller: TextInputController, key: string): void {
  const modifiers = key === "Home" ? (["control"] as const) : [];
  const result = controller.dispatch({ kind: "keyboard", key, modifiers });
  if (!result.ok) throw new Error(result.error.code);
}

function insert(controller: TextInputController, text: string): void {
  const result = controller.dispatch({ kind: "command", commandId: "input.insert", text });
  if (!result.ok) throw new Error(result.error.code);
}

export function fullBoundaries(value: string): readonly number[] {
  return [0, ...graphemeSegments(value).map((cluster) => cluster.end)];
}

function cursorPath(controller: TextInputController): readonly number[] {
  dispatch(controller, "Home");
  const path = [controller.snapshot.cursor];
  while (controller.snapshot.cursor < controller.snapshot.value.length) {
    dispatch(controller, "ArrowRight");
    path.push(controller.snapshot.cursor);
  }
  return path;
}

const MIXED_EDIT_ATOMS = [
  "a",
  "e\u0301",
  "😀",
  "👨‍👩‍👧‍👦",
  "🇺🇸",
  "क्",
  "ष",
  "中",
  "\u200d",
  "x",
  "\r\n",
  "\r",
  "\n",
  "\u0001",
  "\u0600",
  "\u0915",
  "\u094d",
  "\u0937",
  "🇨",
];

export function runMixedEdits(iterations: number): {
  readonly value: string;
  readonly cursors: readonly number[];
} {
  let state = "a😀e\u0301👨‍👩‍👧‍👦🇺🇸क् ष中";
  const controller = new TextInputController({ value: state, maxLength: 65_536 });
  let seed = 0x12345678;
  for (let operation = 0; operation < iterations; operation += 1) {
    seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
    const path = fullBoundaries(state);
    const boundary = path[seed % path.length] ?? 0;
    dispatch(controller, "Home");
    for (let index = 0; index < path.indexOf(boundary); index += 1) {
      dispatch(controller, "ArrowRight");
    }
    const kind = seed % 4;
    if (kind === 0 || kind === 1) {
      seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
      const text = MIXED_EDIT_ATOMS[seed % MIXED_EDIT_ATOMS.length] ?? "x";
      insert(controller, text);
      state = `${state.slice(0, boundary)}${text}${state.slice(boundary)}`;
    } else if (kind === 2 && boundary < state.length) {
      dispatch(controller, "Delete");
      const end = path[path.indexOf(boundary) + 1] ?? state.length;
      state = `${state.slice(0, boundary)}${state.slice(end)}`;
    } else if (kind === 3 && boundary > 0) {
      dispatch(controller, "Backspace");
      const start = path[path.indexOf(boundary) - 1] ?? 0;
      // Backspace removes an emoji, flag or line break whole, else the last code point of a cluster.
      const cluster = state.slice(start, boundary);
      const removed = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3\r\n]/u.test(cluster)
        ? cluster
        : (Array.from(cluster).at(-1) ?? "");
      state = `${state.slice(0, boundary - removed.length)}${state.slice(boundary)}`;
    }
    if (controller.snapshot.value !== state) {
      throw new Error("incremental edit changed text outside the requested grapheme");
    }
    if (!sameNumbers(cursorPath(controller), fullBoundaries(state))) {
      throw new Error("incremental boundaries differ from full segmentation");
    }
  }
  return { value: controller.snapshot.value, cursors: cursorPath(controller) };
}

function sameNumbers(left: readonly number[], right: readonly number[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}
