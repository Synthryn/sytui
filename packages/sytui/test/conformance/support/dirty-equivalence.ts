import { sha256Text } from "../../../src/spec/index.ts";

export const DIRTY_EQUIVALENCE_REVISION = "0.1" as const;
export const DIRTY_TRANSITION_COUNT = 1_000_000 as const;
export const DIRTY_FRAME_CELLS = 48 as const;

export type DirtyPath = "layout" | "cache" | "composition" | "scroll" | "patch";

export interface DirtyTransition {
  readonly id: string;
  readonly path: DirtyPath;
  readonly slot: number;
  readonly delta: number;
}

export interface DirtyState {
  readonly cells: number[];
}

export type DirtyFrame = readonly number[];

export type DirtyRenderer = (
  state: DirtyState,
  previous: DirtyFrame | null,
  transition: DirtyTransition | null,
) => DirtyFrame;

export interface DirtyEquivalenceOptions {
  readonly transitions?: number;
  readonly seed?: number;
  readonly corpus?: readonly DirtyTransition[];
  readonly cleanRender?: DirtyRenderer;
  readonly dirtyRender?: DirtyRenderer;
}

export interface DirtyMismatch {
  readonly sequence: number;
  readonly transition: DirtyTransition;
  readonly cell: number;
  readonly clean: number | null;
  readonly dirty: number | null;
}

export interface DirtySequenceResult {
  readonly transitions: number;
  readonly mismatches: number;
  readonly firstMismatch: DirtyMismatch | null;
  readonly cleanHash: string;
  readonly dirtyHash: string;
}

export interface DirtyEquivalenceReport {
  readonly schemaVersion: 1;
  readonly revision: typeof DIRTY_EQUIVALENCE_REVISION;
  readonly seed: number;
  readonly corpus: DirtySequenceResult;
  readonly generated: DirtySequenceResult;
  readonly status: "passed" | "failed";
}

export const DIRTY_PATHS: readonly DirtyPath[] = Object.freeze([
  "layout",
  "cache",
  "composition",
  "scroll",
  "patch",
]);

export const DIRTY_EQUIVALENCE_CORPUS: readonly DirtyTransition[] = Object.freeze([
  { delta: 1, id: "layout-narrow", path: "layout", slot: 0 },
  { delta: -2, id: "cache-first", path: "cache", slot: 1 },
  { delta: 3, id: "composition-wide", path: "composition", slot: 47 },
  { delta: 2, id: "scroll-top", path: "scroll", slot: 2 },
  { delta: -1, id: "patch-middle", path: "patch", slot: 23 },
  { delta: 7, id: "layout-last", path: "layout", slot: 46 },
  { delta: -6, id: "cache-last", path: "cache", slot: 47 },
  { delta: 4, id: "composition-first", path: "composition", slot: 0 },
  { delta: -3, id: "scroll-bottom", path: "scroll", slot: 45 },
  { delta: 5, id: "patch-zero", path: "patch", slot: 0 },
  { delta: 1, id: "layout-repeat", path: "layout", slot: 23 },
  { delta: -1, id: "cache-repeat", path: "cache", slot: 23 },
  { delta: 2, id: "composition-repeat", path: "composition", slot: 23 },
  { delta: -2, id: "scroll-repeat", path: "scroll", slot: 23 },
  { delta: 3, id: "patch-repeat", path: "patch", slot: 23 },
  { delta: 0, id: "patch-noop", path: "patch", slot: 24 },
]);

export function createDirtyState(): DirtyState {
  return { cells: Array.from({ length: DIRTY_FRAME_CELLS }, (_, index) => index * 17 - 31) };
}

export function applyDirtyTransition(state: DirtyState, transition: DirtyTransition): void {
  const current = state.cells[transition.slot];
  if (current === undefined)
    throw new RangeError(`dirty transition slot ${transition.slot} is invalid`);
  const pathBias = DIRTY_PATHS.indexOf(transition.path) + 1;
  state.cells[transition.slot] = wrapInt32(current + transition.delta * pathBias);
}

export function renderCleanFrame(
  state: DirtyState,
  _previous: DirtyFrame | null,
  _transition: DirtyTransition | null,
): DirtyFrame {
  return Object.freeze([...state.cells]);
}

export function renderDirtyFrame(
  state: DirtyState,
  previous: DirtyFrame | null,
  transition: DirtyTransition | null,
): DirtyFrame {
  if (previous === null) return renderCleanFrame(state, null, transition);
  const frame = [...previous];
  if (transition !== null) {
    const value = state.cells[transition.slot];
    if (value === undefined)
      throw new RangeError(`dirty transition slot ${transition.slot} is invalid`);
    frame[transition.slot] = value;
  }
  return Object.freeze(frame);
}

export function generateDirtyTransition(seed: number, sequence: number): DirtyTransition {
  const random = xorshift32((seed ^ sequence) >>> 0);
  const path = DIRTY_PATHS[random % DIRTY_PATHS.length] ?? "patch";
  const slot = Math.floor(random / DIRTY_PATHS.length) % DIRTY_FRAME_CELLS;
  const delta = (Math.floor(random / (DIRTY_PATHS.length * DIRTY_FRAME_CELLS)) % 15) - 7;
  return Object.freeze({
    delta: delta === 0 ? 1 : delta,
    id: `generated-${sequence}`,
    path,
    slot,
  });
}

export function runDirtyEquivalence(options: DirtyEquivalenceOptions = {}): DirtyEquivalenceReport {
  const transitions = boundedTransitions(options.transitions ?? DIRTY_TRANSITION_COUNT);
  const seed = boundedSeed(options.seed ?? 0x51_7a_91_0d);
  const corpus = options.corpus ?? DIRTY_EQUIVALENCE_CORPUS;
  const cleanRender = options.cleanRender ?? renderCleanFrame;
  const dirtyRender = options.dirtyRender ?? renderDirtyFrame;
  const corpusResult = runSequence(corpus, cleanRender, dirtyRender);
  const generatedResult = runSequence(
    { length: transitions, at: (sequence) => generateDirtyTransition(seed, sequence) },
    cleanRender,
    dirtyRender,
  );
  return Object.freeze({
    corpus: corpusResult,
    generated: generatedResult,
    revision: DIRTY_EQUIVALENCE_REVISION,
    schemaVersion: 1,
    seed,
    status: corpusResult.mismatches === 0 && generatedResult.mismatches === 0 ? "passed" : "failed",
  });
}

function runSequence(
  input:
    | readonly DirtyTransition[]
    | { readonly length: number; readonly at: (sequence: number) => DirtyTransition },
  cleanRender: DirtyRenderer,
  dirtyRender: DirtyRenderer,
): DirtySequenceResult {
  const cleanState = createDirtyState();
  const dirtyState = createDirtyState();
  let cleanFrame: DirtyFrame | null = null;
  let dirtyFrame: DirtyFrame | null = null;
  let cleanAccumulator = 0x811c9dc5;
  let dirtyAccumulator = 0x811c9dc5;
  let mismatches = 0;
  let firstMismatch: DirtyMismatch | null = null;
  const length = input.length;
  for (let sequence = 0; sequence < length; sequence += 1) {
    const transition = isTransitionList(input) ? input[sequence] : input.at(sequence);
    if (transition === undefined) throw new Error(`dirty transition ${sequence} is missing`);
    applyDirtyTransition(cleanState, transition);
    applyDirtyTransition(dirtyState, transition);
    const nextClean = validateFrame(cleanRender(cleanState, cleanFrame, transition));
    const nextDirty = validateFrame(dirtyRender(dirtyState, dirtyFrame, transition));
    const mismatchCell = firstFrameMismatch(nextClean, nextDirty);
    if (mismatchCell !== null) {
      mismatches += 1;
      firstMismatch ??= Object.freeze({
        cell: mismatchCell,
        clean: nextClean[mismatchCell] ?? null,
        dirty: nextDirty[mismatchCell] ?? null,
        sequence,
        transition,
      });
    }
    cleanAccumulator = mixFrame(cleanAccumulator, nextClean);
    dirtyAccumulator = mixFrame(dirtyAccumulator, nextDirty);
    cleanFrame = nextClean;
    dirtyFrame = nextDirty;
  }
  return Object.freeze({
    cleanHash: sha256Text(`${cleanAccumulator >>> 0}:${length}`),
    dirtyHash: sha256Text(`${dirtyAccumulator >>> 0}:${length}`),
    firstMismatch,
    mismatches,
    transitions: length,
  });
}

function isTransitionList(
  input:
    | readonly DirtyTransition[]
    | { readonly length: number; readonly at: (sequence: number) => DirtyTransition },
): input is readonly DirtyTransition[] {
  return !Object.hasOwn(input, "at");
}

function validateFrame(frame: DirtyFrame): DirtyFrame {
  if (frame.length !== DIRTY_FRAME_CELLS)
    throw new Error("dirty renderer returned an invalid frame length");
  for (const value of frame) {
    if (!Number.isSafeInteger(value)) throw new Error("dirty renderer returned a non-integer cell");
  }
  return frame;
}

function firstFrameMismatch(clean: DirtyFrame, dirty: DirtyFrame): number | null {
  for (let index = 0; index < DIRTY_FRAME_CELLS; index += 1) {
    if (clean[index] !== dirty[index]) return index;
  }
  return null;
}

function mixFrame(start: number, frame: DirtyFrame): number {
  let hash = start >>> 0;
  for (const value of frame) {
    hash ^= value ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function boundedTransitions(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > DIRTY_TRANSITION_COUNT) {
    throw new RangeError(`transitions must be an integer from 1 through ${DIRTY_TRANSITION_COUNT}`);
  }
  return value;
}

function boundedSeed(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new RangeError("seed must be an unsigned 32-bit integer");
  }
  return value >>> 0;
}

function xorshift32(value: number): number {
  let result = value >>> 0;
  result ^= result << 13;
  result ^= result >>> 17;
  result ^= result << 5;
  return result >>> 0;
}

function wrapInt32(value: number): number {
  return (value | 0) === value ? value : value | 0;
}
