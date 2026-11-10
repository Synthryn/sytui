import { useMemo } from "react";
import { useLocale } from "../i18n.ts";

/**
 * A `Intl.Collator` for the current locale (`usage: "search"` unless `options` say otherwise),
 * stable while the locale and options are. Typeahead and `useFilter` compare with it.
 */
export function useCollator(options: Intl.CollatorOptions = {}): Intl.Collator {
  const { locale } = useLocale();
  const { usage, sensitivity, ignorePunctuation, numeric, caseFirst } = options;
  return useMemo(
    () => new Intl.Collator(locale, { usage: "search", sensitivity: "base", ...options }),
    // The collator depends on the option values, not on the object they arrive in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale, usage, sensitivity, ignorePunctuation, numeric, caseFirst],
  );
}

/** Locale-aware string matching (RAC `useFilter`): `string` has `substring` at its start, end or anywhere. */
export interface Filter {
  startsWith: (string: string, substring: string) => boolean;
  endsWith: (string: string, substring: string) => boolean;
  contains: (string: string, substring: string) => boolean;
}

/**
 * Matching that follows the locale's collation: with the default `sensitivity: "base"` it ignores
 * case and accents (`"é"` matches `"E"`), and it compares canonically equivalent text as equal.
 * Used to filter the items of a combo box or autocomplete.
 */
export function useFilter(options: Intl.CollatorOptions = {}): Filter {
  const collator = useCollator(options);
  return useMemo(() => {
    const window = (string: string, from: number, length: number): string =>
      string.slice(from, from + length);
    const startsWith = (string: string, substring: string): boolean => {
      const text = string.normalize("NFC");
      const sub = substring.normalize("NFC");
      return sub.length === 0 || collator.compare(window(text, 0, sub.length), sub) === 0;
    };
    const endsWith = (string: string, substring: string): boolean => {
      const text = string.normalize("NFC");
      const sub = substring.normalize("NFC");
      return (
        sub.length === 0 ||
        collator.compare(window(text, text.length - sub.length, sub.length), sub) === 0
      );
    };
    const contains = (string: string, substring: string): boolean => {
      const text = string.normalize("NFC");
      const sub = substring.normalize("NFC");
      if (sub.length === 0) return true;
      for (let at = 0; at + sub.length <= text.length; at += 1) {
        if (collator.compare(window(text, at, sub.length), sub) === 0) return true;
      }
      return false;
    };
    return { startsWith, endsWith, contains };
  }, [collator]);
}
