/**
 * The lint plugin, `@synthryn/sytui/lint`: the one place for style and misuse warnings. It loads in
 * oxlint (`jsPlugins`) and in ESLint. An app with its own `@theme` makes its own plugin file that
 * default-exports `createPlugin({ theme })`.
 *
 * @packageDocumentation
 * @beta
 */
import type { Rule } from "./lint/ast.ts";
import { classRules } from "./lint/class-rules.ts";
import { componentRules } from "./lint/component-rules.ts";
import { keymapRule } from "./lint/keymap-rule.ts";
import { markupRules } from "./lint/markup-rules.ts";
import { createClassCheck } from "./lint/verdicts.ts";
import type { TailwindCompilerOptions } from "./tailwind/compiler.ts";

export type SytuiLintThemeOptions = Pick<TailwindCompilerOptions, "theme" | "customVariants">;

/** What a linter reports as an error; every other rule is a warning. */
const ERRORS = new Set(["known-class", "focus-lost", "keymap"]);

export interface SytuiLintPlugin {
  readonly meta: { readonly name: "sytui" };
  readonly rules: Readonly<Record<string, Rule>>;
  readonly configs: {
    /** An ESLint flat config that turns every rule on. */
    readonly recommended: {
      readonly plugins: { readonly sytui: SytuiLintPlugin };
      readonly rules: Readonly<Record<string, "error" | "warn">>;
    };
  };
}

export async function createPlugin(options: SytuiLintThemeOptions = {}): Promise<SytuiLintPlugin> {
  const rules: Readonly<Record<string, Rule>> = {
    ...classRules(await createClassCheck(options)),
    ...componentRules,
    ...markupRules,
    keymap: keymapRule,
  };
  const plugin: SytuiLintPlugin = {
    meta: { name: "sytui" },
    rules,
    configs: {
      recommended: {
        get plugins() {
          return { sytui: plugin };
        },
        rules: Object.fromEntries(
          Object.keys(rules).map((name) => [`sytui/${name}`, ERRORS.has(name) ? "error" : "warn"]),
        ),
      },
    },
  };
  return plugin;
}

const plugin: SytuiLintPlugin = await createPlugin();

export default plugin;
