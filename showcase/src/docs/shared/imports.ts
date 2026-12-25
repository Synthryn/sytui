import * as dates from "@internationalized/date";
import * as sytui from "@synthryn/sytui";
import * as react from "react";
import * as stately from "react-stately";
import type { ComponentDoc } from "./doc.ts";

/** Where a sample's names come from, the earlier package winning a shared name. */
const PACKAGES = [
  ["@synthryn/sytui", sytui],
  ["react", react],
  ["@internationalized/date", dates],
  ["react-stately", stately],
] as const;

/** The types samples name; a type leaves nothing in a module to look up. */
const TYPES = [
  ["@synthryn/sytui", ["TreeItemRenderProps", "VirtualFeedHandle"]],
  ["react", ["ReactElement"]],
  ["react-stately", ["Key", "QueuedToast", "SortDescriptor"]],
  ["react-stately/Color", ["Color"]],
] as const;

/** Whether `source` renders, calls or passes `name` without declaring it itself. */
function uses(source: string, name: string): boolean {
  if (!source.includes(name)) return false;
  const used = new RegExp(
    `<${name}(?![\\w-])|(?<![\\w.])${name}\\s*[(<.]|[{(\\[=:,]\\s*${name}\\s*[})\\],;]`,
    "u",
  );
  const declared = new RegExp(`\\b(?:const|let|function|class)\\s+${name}\\b`, "u");
  return used.test(source) && !declared.test(source);
}

/** `source` under the import lines it needs, so a copied sample compiles in another project. */
function withImportLines(source: string): string {
  const taken = new Set<string>();
  const lines = PACKAGES.flatMap(([from, module]) => {
    const names = Object.keys(module)
      .filter((name) => /^[A-Za-z_]\w*$/u.test(name) && name !== "default")
      .filter((name) => !taken.has(name) && uses(source, name))
      .toSorted();
    for (const name of names) taken.add(name);
    return names.length === 0 ? [] : [`import { ${names.join(", ")} } from "${from}";`];
  });
  for (const [from, names] of TYPES) {
    // Only in a type position: "Color" alone is also a label or a heading.
    const used = names.filter((name) => new RegExp(`[:<|&]\\s*${name}\\b`, "u").test(source));
    if (used.length > 0) lines.push(`import type { ${used.join(", ")} } from "${from}";`);
  }
  return lines.length === 0 ? source : `${lines.join("\n")}\n\n${source}`;
}

/** A page whose every sample, its variants' and parts' included, carries its import lines. */
export function withImports(doc: ComponentDoc): ComponentDoc {
  return {
    ...doc,
    source: withImportLines(doc.source),
    ...(doc.variants === undefined
      ? {}
      : {
          variants: doc.variants.map((variant) =>
            variant.source === undefined
              ? variant
              : { ...variant, source: withImportLines(variant.source) },
          ),
        }),
    ...(doc.parts === undefined ? {} : { parts: doc.parts.map(withImports) }),
  };
}
