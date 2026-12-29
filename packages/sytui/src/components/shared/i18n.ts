import { createContext, createElement, useContext, useMemo, type ReactNode } from "react";

export type Direction = "ltr" | "rtl";

export interface Locale {
  /** BCP 47 tag, such as `"de-DE"`. */
  locale: string;
  direction: Direction;
}

export const DEFAULT_LOCALE = "en-US";

// Scripts and languages written right to left; used when `Intl.Locale` cannot say.
const RTL_SCRIPTS: Record<string, true> = {
  Arab: true,
  Hebr: true,
  Thaa: true,
  Syrc: true,
  Nkoo: true,
  Adlm: true,
  Rohg: true,
};
const RTL_LANGUAGES: Record<string, true> = {
  ar: true,
  he: true,
  fa: true,
  ur: true,
  ps: true,
  sd: true,
  ug: true,
  yi: true,
  dv: true,
  ckb: true,
  syr: true,
};

interface TextInfoLocale extends Intl.Locale {
  getTextInfo?: () => { direction: Direction };
  textInfo?: { direction: Direction };
}

/** The writing direction of `locale`; an invalid tag is left to right. */
export function directionOf(locale: string): Direction {
  let parsed: TextInfoLocale;
  try {
    parsed = new Intl.Locale(locale);
  } catch (error: unknown) {
    if (error instanceof RangeError) return "ltr";
    throw error;
  }
  const info = parsed.getTextInfo?.() ?? parsed.textInfo;
  if (info !== undefined) return info.direction;
  if (parsed.script !== undefined) return Object.hasOwn(RTL_SCRIPTS, parsed.script) ? "rtl" : "ltr";
  return Object.hasOwn(RTL_LANGUAGES, parsed.language) ? "rtl" : "ltr";
}

const LocaleContext = createContext<Locale>({
  locale: DEFAULT_LOCALE,
  direction: directionOf(DEFAULT_LOCALE),
});

export interface I18nProviderProps {
  /** BCP 47 tag; components below format and navigate for it. Changing it re-renders without remounting. */
  locale?: string;
  children?: ReactNode;
}

/** Sets the locale of everything below it; `run()` mounts one with the configured locale at the root. */
export function I18nProvider(props: I18nProviderProps): ReactNode {
  const { locale, children } = props;
  const parent = useContext(LocaleContext);
  const value = useMemo<Locale>(
    () =>
      locale === undefined
        ? parent
        : { locale, direction: locale === parent.locale ? parent.direction : directionOf(locale) },
    [locale, parent],
  );
  // The engine resolves `dir` from the nearest element above, so a nodeless scope states it for the
  // elements below. A left-to-right app states nothing.
  const dir = value.direction === "rtl" || parent.direction === "rtl" ? value.direction : undefined;
  return createElement(
    LocaleContext.Provider,
    { value },
    createElement("theme-scope", { dir }, children),
  );
}

export function useLocale(): Locale {
  return useContext(LocaleContext);
}

/** A horizontal row's default classes in `direction`: the engine does not mirror rows, so right to left is `flex-row-reverse`. */
export function mirrorRow(className: string, direction: Direction): string {
  return direction === "rtl" ? className.replace("flex-row", "flex-row-reverse") : className;
}
