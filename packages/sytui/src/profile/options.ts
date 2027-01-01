import type { ReactElement } from "react";
import type { SytuiProfileConfig } from "../config/types.ts";
import type { DirectInputHooks } from "../direct-event-types.ts";

export interface KeyChord {
  readonly key: string;
  readonly ctrl: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
  readonly super: boolean;
}

export type FrameTrigger = "key" | "pointer" | "resize" | "state";

/** A frame on its way to the engine; times are `performance.now()`. */
export interface PublishedFrame {
  readonly transaction: string | null;
  readonly trigger: FrameTrigger;
  /**
   * When its cause began: the first input that asked for it, else the first render. An input that
   * asked for no frame is the cause of none.
   */
  readonly startedAt: number;
  /** What `targetOf` said of that input. */
  readonly target: string | null;
  readonly publishedAt: number;
  /** Changes sent to the engine. */
  readonly ops: number;
}

/** Told of what the profiler measures as it happens, inside the app's own work: must not throw. */
export interface FrameObserver {
  published(frame: PublishedFrame): void;
  /** The engine drew the frame of this transaction. */
  applied(transaction: string, at: number): void;
  /** The element an input went to, asked before the app handles it; null when it is not known. */
  targetOf(node: bigint): string | null;
  /** An input event is being handled; `since` is when it arrived or, unknown, when its turn came. */
  handling(since: number): void;
  /** The oldest event being handled is done. */
  handled(): void;
}

/** Drawn over the app for somebody who looks at it from outside; no part of the app. */
export interface AppInspector {
  /** Rendered beside the app's tree and outside what is measured. */
  readonly element: ReactElement;
  /** Asked before the app and before the profiler's own key; true keeps the input from both. */
  readonly input: Pick<DirectInputHooks, "preRouteEvent" | "preRouteRecord" | "preRouteKey">;
  /** Whether a native node is its own. */
  owns(node: bigint): boolean;
}

export interface ResolvedProfile {
  readonly budgetMs: number;
  readonly overlayKey: KeyChord;
  readonly file: string | undefined;
  readonly observer?: FrameObserver;
  readonly inspector?: AppInspector;
  /** Only `observer` wants the frames: no log, no exit summary and no overlay key. */
  readonly observedOnly?: boolean;
  /** The clock to measure with instead of `performance.now`. */
  readonly now?: () => number;
}

const DEFAULT_BUDGET_MS = 16;
const DEFAULT_OVERLAY_KEY = "f12";

const MODIFIER_NAMES: Readonly<Record<string, "ctrl" | "shift" | "alt" | "meta" | "super">> = {
  ctrl: "ctrl",
  control: "ctrl",
  shift: "shift",
  alt: "alt",
  option: "alt",
  meta: "meta",
  super: "super",
  cmd: "super",
  command: "super",
};

export function parseKeyChord(text: string): KeyChord {
  const parts = text
    .toLowerCase()
    .split("+")
    .map((part) => part.trim());
  const key = parts.pop() ?? "";
  const chord = { key, ctrl: false, shift: false, alt: false, meta: false, super: false };
  for (const part of parts) {
    const modifier = MODIFIER_NAMES[part];
    if (modifier === undefined)
      throw new TypeError(`profile.overlayKey: unknown modifier "${part}"`);
    chord[modifier] = true;
  }
  if (key === "")
    throw new TypeError("profile.overlayKey needs a key, for example f12 or ctrl+shift+p");
  return chord;
}

/** Whether a key press (`key` plus its modifier names) is exactly `chord`; other modifiers such as lock keys are ignored. */
export function matchesKeyChord(
  chord: KeyChord,
  key: string,
  modifiers: readonly string[],
): boolean {
  const held = new Set<string>();
  for (const name of modifiers) {
    const modifier = MODIFIER_NAMES[name.toLowerCase()];
    if (modifier !== undefined) held.add(modifier);
  }
  return (
    key.toLowerCase() === chord.key &&
    held.has("ctrl") === chord.ctrl &&
    held.has("shift") === chord.shift &&
    held.has("alt") === chord.alt &&
    held.has("meta") === chord.meta &&
    held.has("super") === chord.super
  );
}

function fromEnvironment(setting: string | undefined): SytuiProfileConfig | null {
  if (setting === undefined) return null;
  if (setting.startsWith("file=")) {
    const file = setting.slice(5);
    return file === "" ? {} : { file };
  }
  return ["1", "true", "on"].includes(setting.toLowerCase()) ? {} : null;
}

/**
 * The effective profile settings: `run`'s `profile` option wins, then `SYTUI_PROFILE`
 * (`1`, or `file=<path>`). `null` means profiling is off and nothing is installed.
 */
export function resolveProfile(
  option: boolean | SytuiProfileConfig | undefined,
  environment: string | undefined,
): ResolvedProfile | null {
  const options =
    option === undefined ? fromEnvironment(environment) : option === true ? {} : option;
  if (options === null || options === false || options.enabled === false) return null;
  const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
  if (!Number.isFinite(budgetMs) || budgetMs <= 0) {
    throw new TypeError("profile.budgetMs must be a positive number of milliseconds");
  }
  return Object.freeze({
    budgetMs,
    overlayKey: parseKeyChord(options.overlayKey ?? DEFAULT_OVERLAY_KEY),
    file: options.file,
  });
}
