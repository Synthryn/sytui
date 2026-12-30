// `sytui editor-css`: the stylesheet an editor's Tailwind extension reads, so that it completes the
// classes an app can use here and leaves out the ones SyTUI refuses.

import { __unstable__loadDesignSystem } from "tailwindcss";
import { judgeClasses } from "./lint/verdicts.ts";
import { createTailwindCompiler } from "./tailwind/compiler.ts";
import { tailwindSource } from "./tailwind/source.ts";
import { withComponentTheme } from "./tailwind/default-compiler.ts";

/** One compiler holds only so many classes. */
const CLASSES_PER_COMPILER = 200;
/** A scale step, a fraction or a palette colour: the values of one utility, which share a verdict. */
const SCALE_VALUE = /-(?:[a-z]+-(?:50|950|[1-9]00)|\d+(?:\.\d+)?(?:\/\d+)?)$/u;

const HEADER = `/*
 * Written by \`sytui editor-css\`. For the Tailwind CSS IntelliSense extension, in
 * .vscode/settings.json:
 *
 *   "tailwindCSS.experimental.configFile": "sytui.editor.css"
 */
`;

/** `theme` is the text of the app's own `@theme` rules, when it has any. */
export async function editorCss(options: { readonly theme?: string } = {}): Promise<string> {
  const themed = withComponentTheme(options);
  const { source } = tailwindSource(themed);
  const system = await __unstable__loadDesignSystem(source, { base: "/" });
  const utilities = new Map<string, string[]>();
  for (const [name] of system.getClassList()) {
    const stem = name.replace(SCALE_VALUE, "");
    const members = utilities.get(stem);
    if (members === undefined) utilities.set(stem, [name]);
    else members.push(name);
  }
  const groups = [...utilities.values()];
  const refused: string[] = [];
  for (let start = 0; start < groups.length; start += CLASSES_PER_COMPILER) {
    const batch = groups.slice(start, start + CLASSES_PER_COMPILER);
    const compiler = await createTailwindCompiler(themed);
    const verdicts = judgeClasses(
      compiler,
      batch.map(([first = ""]) => first),
      [],
    );
    for (const members of batch) {
      if (verdicts.get(members[0] ?? "")?.kind === "refused") refused.push(...members);
    }
  }
  const excluded = refused.map((name) => `@source not inline(${JSON.stringify(name)});`);
  return `${HEADER}${source}\n${excluded.join("\n")}\n`;
}
