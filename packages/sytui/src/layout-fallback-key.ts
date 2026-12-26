interface LayoutKeyEvent {
  readonly key: string;
  readonly baseLayoutKey?: string;
}

/**
 * The US key at the pressed position, for matching a shortcut the typed character cannot match: a
 * single character outside ASCII (Cyrillic, Greek, Hebrew) or a digit key that types a symbol
 * (AZERTY). `undefined` for Latin letters, so Dvorak, Colemak and QWERTZ keep the printed letter.
 */
export function layoutFallbackKey(event: LayoutKeyEvent): string | undefined {
  const base = event.baseLayoutKey;
  if (base === undefined || base === event.key) return undefined;
  return /^\P{ASCII}$/u.test(event.key) || /^[0-9]$/.test(base) ? base : undefined;
}

/**
 * The key an application compares with its own shortcuts: the typed key, or the US key at that
 * position when a modifier other than Shift is held and the typed character cannot name one.
 */
export function shortcutKey(
  event: LayoutKeyEvent & { readonly modifiers: readonly string[] },
): string {
  const chord = event.modifiers.some((modifier) => modifier !== "shift");
  return (chord ? layoutFallbackKey(event) : undefined) ?? event.key;
}
