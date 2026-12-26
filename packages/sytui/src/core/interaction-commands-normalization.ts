import {
  KEY_ALIASES,
  MAX_COMPOSITE_KEY_LENGTH,
  errorRecord,
  normalizeModifiers,
  type InteractionResult,
  type KeyModifier,
  type KeyStroke,
} from "./interaction-shared.ts";
import { success, failure } from "../runtime/result.ts";

/** Takes modifier names as written (`ctrl`, `mod`, `option`) and refuses the ones it does not know. */
export function normalizeKeyStroke(
  input: Readonly<{ key: string; modifiers?: readonly string[] | undefined }>,
): InteractionResult<KeyStroke> {
  if (input.key.length === 0 || input.key.length > 64) {
    return failure(
      errorRecord(
        "interaction-command-invalid",
        "interaction.key",
        ["a key name between 1 and 64 characters"],
        [input.key],
        "use a normalized terminal key name",
      ),
    );
  }
  const sourceModifiers = input.modifiers ?? [];
  const modifiers: KeyModifier[] = [];
  for (const modifier of sourceModifiers) {
    const normalized = normalizeModifierAlias(modifier);
    if (normalized === undefined) {
      return failure(
        errorRecord(
          "interaction-command-invalid",
          "interaction.key",
          ["known key modifiers (alt, control, meta, shift, or super)"],
          [typeof modifier === "string" ? modifier : "<non-string>"],
          "use a supported modifier or its command/option alias",
        ),
      );
    }
    modifiers.push(normalized);
  }
  if (modifiers.length > 5 || new Set<KeyModifier>(modifiers).size !== modifiers.length) {
    return failure(
      errorRecord(
        "interaction-command-invalid",
        "interaction.key",
        ["at most five unique key modifiers"],
        [JSON.stringify(sourceModifiers)],
        "remove duplicate or unsupported modifiers",
      ),
    );
  }
  const normalizedName = input.key.toLowerCase();
  // A typed upper-case letter is Shift plus the letter, however the terminal reported it.
  if (input.key.length === 1 && input.key !== normalizedName && !modifiers.includes("shift")) {
    modifiers.push("shift");
  }
  const canonical =
    (Object.hasOwn(KEY_ALIASES, normalizedName) ? KEY_ALIASES[normalizedName] : undefined) ??
    normalizedName;
  return success(Object.freeze({ key: canonical, modifiers: normalizeModifiers(modifiers) }));
}

export function normalizeModifierAlias(modifier: unknown): KeyModifier | undefined {
  const name = typeof modifier === "string" ? modifier.toLowerCase() : "";
  switch (name) {
    case "alt":
    case "option":
      return "alt";
    case "control":
    case "ctrl":
      return "control";
    case "meta":
      return "meta";
    // The platform's primary shortcut modifier: Command on macOS, Ctrl elsewhere.
    case "mod":
      return process.platform === "darwin" ? "super" : "control";
    case "cmd":
    case "command":
    case "super":
      return "super";
    case "shift":
      return "shift";
    default:
      return undefined;
  }
}

export function keySignature(keys: readonly KeyStroke[]): InteractionResult<string> {
  if (keys.length === 0 || keys.length > MAX_COMPOSITE_KEY_LENGTH) {
    return failure(
      errorRecord(
        "interaction-command-invalid",
        "interaction.key-sequence",
        [`between 1 and ${MAX_COMPOSITE_KEY_LENGTH} key strokes`],
        [String(keys.length)],
        "register a bounded composite key sequence",
      ),
    );
  }
  const normalized: string[] = [];
  for (const key of keys) {
    const checked = normalizeKeyStroke(key);
    if (!checked.ok) return checked;
    const modifiers = checked.value.modifiers ?? [];
    normalized.push(`${modifiers.join("+")}${modifiers.length > 0 ? "+" : ""}${checked.value.key}`);
  }
  return success(normalized.join(">"));
}

export function matchedKeyboardInput(sequence: readonly KeyStroke[]): InteractionResult<
  Readonly<{
    readonly key: string;
    readonly modifiers: readonly KeyModifier[];
    readonly sequence: readonly KeyStroke[];
  }>
> {
  const signature = keySignature(sequence);
  if (!signature.ok) return signature;
  const normalized: KeyStroke[] = [];
  for (const stroke of sequence) {
    const checked = normalizeKeyStroke(stroke);
    if (!checked.ok) return checked;
    normalized.push(checked.value);
  }
  const frozenSequence = Object.freeze(normalized);
  const last = frozenSequence.at(-1);
  if (last === undefined) {
    return failure(
      errorRecord(
        "interaction-command-invalid",
        "interaction.key-sequence",
        ["at least one key stroke"],
        ["empty"],
        "register and dispatch a non-empty key sequence",
      ),
    );
  }
  return success(
    Object.freeze({
      key: last.key,
      modifiers: last.modifiers ?? Object.freeze([]),
      sequence: frozenSequence,
    }),
  );
}
