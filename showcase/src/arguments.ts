import { THEME_IDS, type ThemeMode } from "./theme.ts";

/** What the command line asks the showcase to open with. */
export interface StartRequest {
  readonly initialSlug?: string;
  readonly initialMode?: ThemeMode;
  readonly renderer?: "kitty" | "cell";
}

const USAGE = `usage: sytui-showcase [page] [--theme=<id> | --light | --dark] [--cell | --kitty]\nthemes: ${THEME_IDS.join(", ")}`;

/** A name without case or separators, so `DatePicker`, `datepicker` and `date-picker` agree. */
const plain = (name: string): string => name.toLowerCase().replaceAll(/[^a-z0-9]/gu, "");

/**
 * Read `[page] [--theme=<id> | --light | --dark] [--cell | --kitty]`. The page is a component name in any
 * spelling of case and hyphens ("button", "DatePicker", "date-picker"). Returns the message to print when the line is not
 * understood.
 */
export function parseArguments(
  argv: readonly string[],
  slugs: readonly string[],
): StartRequest | { readonly error: string } {
  let initialSlug: string | undefined;
  let initialMode: ThemeMode | undefined;
  let renderer: "kitty" | "cell" | undefined;
  for (const argument of argv) {
    if (argument === "--light" || argument === "--dark") {
      initialMode = argument === "--light" ? "light" : "dark";
    } else if (argument.startsWith("--theme=")) {
      const id = THEME_IDS.find((candidate) => candidate === argument.slice("--theme=".length));
      if (id === undefined) return { error: `unknown theme ${argument.slice(8)}\n${USAGE}` };
      initialMode = id;
    } else if (argument === "--cell" || argument === "--kitty") {
      renderer = argument === "--cell" ? "cell" : "kitty";
    } else if (argument.startsWith("-")) {
      return { error: `unknown option ${argument}\n${USAGE}` };
    } else if (initialSlug !== undefined) {
      return { error: `only one page can be opened\n${USAGE}` };
    } else {
      const wanted = plain(argument);
      const slug = slugs.find((candidate) => plain(candidate) === wanted);
      if (slug === undefined) return { error: `no page named ${argument}\n${USAGE}` };
      initialSlug = slug;
    }
  }
  return {
    ...(initialSlug === undefined ? {} : { initialSlug }),
    ...(initialMode === undefined ? {} : { initialMode }),
    ...(renderer === undefined ? {} : { renderer }),
  };
}
