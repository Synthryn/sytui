/** Developer profiling (`run(app, { profile })` or `SYTUI_PROFILE`): per-frame JSONL records, slow-frame warnings, an exit summary and an overlay. */
export interface ProfileOptions {
  /** Frames slower than this many milliseconds log a `sytui.profile.slow` warning. Default 16. */
  readonly budgetMs?: number;
  /** Chord that toggles the on-screen overlay, as `ctrl+shift+p`. Default `ctrl+shift+p`. */
  readonly overlayKey?: string;
  /** JSONL file for the profile records. Default: the `SYTUI_LOG` file. */
  readonly file?: string;
}

export interface KeyChord {
  readonly key: string;
  readonly ctrl: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

export interface ResolvedProfile {
  readonly budgetMs: number;
  readonly overlayKey: KeyChord;
  readonly file: string | undefined;
}

export const DEFAULT_BUDGET_MS = 16;
export const DEFAULT_OVERLAY_KEY = "ctrl+shift+p";

const MODIFIER_NAMES: Readonly<Record<string, "ctrl" | "shift" | "alt" | "meta">> = {
  ctrl: "ctrl",
  control: "ctrl",
  shift: "shift",
  alt: "alt",
  option: "alt",
  meta: "meta",
  super: "meta",
  cmd: "meta",
};

export function parseKeyChord(text: string): KeyChord {
  const parts = text
    .toLowerCase()
    .split("+")
    .map((part) => part.trim());
  const key = parts.pop() ?? "";
  const chord = { key, ctrl: false, shift: false, alt: false, meta: false };
  for (const part of parts) {
    const modifier = MODIFIER_NAMES[part];
    if (modifier === undefined)
      throw new TypeError(`profile.overlayKey: unknown modifier "${part}"`);
    chord[modifier] = true;
  }
  if (key === "") throw new TypeError("profile.overlayKey needs a key, for example ctrl+shift+p");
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
    held.has("meta") === chord.meta
  );
}

function fromEnvironment(setting: string | undefined): ProfileOptions | null {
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
  option: boolean | ProfileOptions | undefined,
  environment: string | undefined,
): ResolvedProfile | null {
  const options =
    option === undefined ? fromEnvironment(environment) : option === true ? {} : option;
  if (options === null || options === false) return null;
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
