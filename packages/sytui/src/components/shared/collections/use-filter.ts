import { useMemo } from "react";
import { useLocale } from "../i18n.ts";
import { useContentStable } from "../utils.ts";

/**
 * A `Intl.Collator` for the current locale (`usage: "search"` unless `options` say otherwise),
 * stable while the locale and options are. Typeahead and `useFilter` compare with it.
 */
export function useCollator(options: Intl.CollatorOptions = {}): Intl.Collator {
  const { locale } = useLocale();
  // The collator depends on the option values, not on the object they arrive in.
  const stable = useContentStable(options);
  return useMemo(
    () => new Intl.Collator(locale, { usage: "search", sensitivity: "base", ...stable }),
    [locale, stable],
  );
}

const NOT_ASCII = /[^\u0000-\u007f]/u;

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
    /** Whether a part of `text` that begins at `from(length)` compares equal to `sub`. */
    const matches = (text: string, sub: string, from: (length: number) => number): boolean => {
      const equal = (length: number): boolean => {
        const at = from(length);
        return (
          at >= 0 &&
          at + length <= text.length &&
          collator.compare(text.slice(at, at + length), sub) === 0
        );
      };
      if (equal(sub.length)) return true;
      // Text that compares equal need not be equally long ("ß" and "ss"), which ASCII never is.
      if (!NOT_ASCII.test(text) && !NOT_ASCII.test(sub)) return false;
      return [-1, 1, -2, 2].some((off) => sub.length + off > 0 && equal(sub.length + off));
    };
    const startsWith = (string: string, substring: string): boolean => {
      const sub = substring.normalize("NFC");
      return sub.length === 0 || matches(string.normalize("NFC"), sub, () => 0);
    };
    const endsWith = (string: string, substring: string): boolean => {
      const text = string.normalize("NFC");
      const sub = substring.normalize("NFC");
      return sub.length === 0 || matches(text, sub, (length) => text.length - length);
    };
    const contains = (string: string, substring: string): boolean => {
      const text = string.normalize("NFC");
      const sub = substring.normalize("NFC");
      if (sub.length === 0) return true;
      for (let at = 0; at < text.length; at += 1) {
        if (matches(text, sub, () => at)) return true;
      }
      return false;
    };
    return { startsWith, endsWith, contains };
  }, [collator]);
}
