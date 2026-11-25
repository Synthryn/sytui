import { createRequire } from "node:module";
import type * as Postcss from "postcss";

let postcss: typeof Postcss | undefined;

function isPostcss(value: unknown): value is typeof Postcss {
  return typeof value === "function" && "parse" in value && typeof value.parse === "function";
}

/**
 * Parses CSS with postcss, which loads at the first call: a start that serves its styles from a
 * precompiled snapshot never parses CSS, so it never pays for the parser.
 */
export function parseCss(css: string): Postcss.Root {
  if (postcss === undefined) {
    const loaded: unknown = createRequire(import.meta.url)("postcss");
    if (!isPostcss(loaded)) throw new TypeError("postcss did not load as a CommonJS module");
    postcss = loaded;
  }
  return postcss.parse(css);
}
