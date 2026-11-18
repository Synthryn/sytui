import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  CSS_COLOR_NAMES,
  CSS_NAMED_COLORS,
  TAILWIND_COLOR_NAMES,
  TAILWIND_COLOR_SHADES,
  parseTailwindColorUtilityValue,
  tailwindColorToTerminalLiteral,
} from "../../packages/sytui/src/core/tailwind-colors.ts";
import {
  DEFAULT_STYLE_BREAKPOINTS,
  DEFAULT_STYLE_CONTAINER_BREAKPOINTS,
  TAILWIND_VARIANT_CASCADE_ORDER,
} from "../../packages/sytui/src/core/style-variant-tables.ts";

const output = fileURLToPath(
  new URL("../../crates/sytui-engine-style/src/style_authoring_data.rs", import.meta.url),
);
const mode = process.argv[2] ?? "--check";
if (mode !== "--check" && mode !== "--write") throw new Error("use --check or --write");
const names = new Set(Object.keys(CSS_NAMED_COLORS));
for (const name of TAILWIND_COLOR_NAMES) {
  for (const shade of TAILWIND_COLOR_SHADES) names.add(`${name}-${shade}`);
}
const palette = [];
for (const name of [...names].toSorted()) {
  const intent = parseTailwindColorUtilityValue(name);
  if (intent === null) throw new Error(`canonical palette color is invalid: ${name}`);
  const literal = tailwindColorToTerminalLiteral(intent);
  if (literal !== null) palette.push(`    (${JSON.stringify(name)}, ${JSON.stringify(literal)}),`);
}
function numericTable(name, values, doc) {
  const rows = Object.entries(values)
    .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, value]) => {
      if (!Number.isSafeInteger(value) || value < 0 || value > 65536)
        throw new Error(`invalid authoring rank or breakpoint: ${key}`);
      return `    (${JSON.stringify(key)}, ${String(value).replace(/\B(?=(?:\d{3})+$)/gu, "_")}),`;
    });
  const declaration = `pub const ${name}: &[(&str, u32)] =`;
  const compact = `&[${rows.map((row) => row.trim().slice(0, -1)).join(", ")}];`;
  const docLine = `/// ${doc}\n`;
  if (declaration.length + compact.length + 1 <= 100)
    return `${docLine}${declaration} ${compact}\n`;
  if (compact.length + 4 <= 100) return `${docLine}${declaration}\n    ${compact}\n`;
  return `${docLine}${declaration} &[\n${rows.join("\n")}\n];\n`;
}
const generated =
  `//! Generated authoring data: palette literals, variant ranks, breakpoints and CSS color names.\n` +
  `// Generated from the first-party color and variant authoring data.\n` +
  `/// Terminal color literal for each canonical palette color name.\n` +
  `pub const PALETTE: &[(&str, &str)] = &[\n${palette.join("\n")}\n];\n\n` +
  numericTable(
    "VARIANT_ORDER",
    TAILWIND_VARIANT_CASCADE_ORDER,
    "Cascade rank of each variant name.",
  ) +
  "\n" +
  numericTable(
    "VIEWPORT_BREAKPOINTS",
    DEFAULT_STYLE_BREAKPOINTS,
    "Minimum width of each viewport breakpoint name.",
  ) +
  "\n" +
  numericTable(
    "CONTAINER_BREAKPOINTS",
    DEFAULT_STYLE_CONTAINER_BREAKPOINTS,
    "Minimum width of each container breakpoint name.",
  ) +
  "\n" +
  `/// Sorted CSS named colors.\npub const CSS_COLOR_NAMES: &[&str] = &[\n${[...CSS_COLOR_NAMES]
    .toSorted()
    .map((name) => `    ${JSON.stringify(name)},`)
    .join("\n")}\n];\n`;
if (mode === "--write") writeFileSync(output, generated);
else if (readFileSync(output, "utf8") !== generated)
  throw new Error(
    "native authoring data is stale; run node scripts/spec/generate-native-authoring-data.mjs --write",
  );
process.stdout.write(`native authoring data ${mode === "--write" ? "updated" : "is current"}\n`);
