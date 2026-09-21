import {
  assessStyleContrast,
  compileStyle,
  type StyleCompilation,
  type StyleEnvironment,
  type StyleRecipe,
  type StyleState,
  type StyleTheme,
} from "@sytui/core";
import { contractSuccess, type ContractResult } from "@sytui/spec";

import {
  UI_THEME_CLASS_NAMES,
  UI_THEME_GLYPH_POLICY,
  UI_THEME_RECIPES,
  deepFreeze,
  type UIThemeGlyphPolicy,
  type UIThemeRecipeName,
  type UIThemeTypographyRole,
  type UIThemeVisualState,
} from "./theme-model.ts";
import { withUIThemeGlyphs } from "./theme-resolution.ts";

/** One immutable, inspectable visual contract for a catalogue recipe. */
export interface UIThemeRecipeContract {
  readonly name: UIThemeRecipeName;
  readonly className: string;
  readonly recipe: StyleRecipe;
  readonly states: readonly UIThemeVisualState[];
  readonly typography: UIThemeTypographyRole;
  readonly glyph: UIThemeGlyphPolicy;
}

/** Inputs for compiling and inspecting one recipe under a terminal profile. */
export interface UIThemeRecipeInspectionOptions {
  readonly state?: Partial<StyleState>;
  readonly environment?: StyleEnvironment;
  readonly minimumContrastRatio?: number;
}

/** A compiled recipe plus its deterministic readability assessment. */
export interface UIThemeRecipeInspection {
  readonly contract: UIThemeRecipeContract;
  readonly compilation: StyleCompilation;
  readonly contrast: ReturnType<typeof assessStyleContrast>;
}

export type UIThemeRecipeInspectionResult = ContractResult<UIThemeRecipeInspection>;

/** The state axes understood by all catalogue recipe inspectors. */
const UI_THEME_STATE_KEYS = [
  "focus",
  "focusWithin",
  "hover",
  "selected",
  "active",
  "disabled",
] as const satisfies readonly Exclude<UIThemeVisualState, "base">[];

/**
 * One frozen map joins the class-name and recipe paths. Consumers can inspect
 * the same state, typography, and glyph contract that catalogue components use.
 */
export const UI_THEME_RECIPE_CONTRACTS: Readonly<Record<UIThemeRecipeName, UIThemeRecipeContract>> =
  deepFreeze({
    "ui-surface": createUIThemeRecipeContract("ui-surface"),
    "ui-panel": createUIThemeRecipeContract("ui-panel"),
    "ui-dialog": createUIThemeRecipeContract("ui-dialog"),
    "ui-menu": createUIThemeRecipeContract("ui-menu"),
    "ui-table": createUIThemeRecipeContract("ui-table"),
    "ui-status": createUIThemeRecipeContract("ui-status"),
    "ui-error": createUIThemeRecipeContract("ui-error"),
    "ui-loading": createUIThemeRecipeContract("ui-loading"),
    "ui-disabled": createUIThemeRecipeContract("ui-disabled"),
    "ui-button": createUIThemeRecipeContract("ui-button"),
    "ui-input": createUIThemeRecipeContract("ui-input"),
    "ui-radio": createUIThemeRecipeContract("ui-radio"),
    "ui-checkbox": createUIThemeRecipeContract("ui-checkbox"),
    "ui-switch": createUIThemeRecipeContract("ui-switch"),
    "ui-status-empty": createUIThemeRecipeContract("ui-status-empty"),
    "ui-status-loading": createUIThemeRecipeContract("ui-status-loading"),
    "ui-status-failure": createUIThemeRecipeContract("ui-status-failure"),
  });

/** Return the immutable visual contract for one built-in recipe. */
export function getUIThemeRecipeContract(name: UIThemeRecipeName): UIThemeRecipeContract {
  return UI_THEME_RECIPE_CONTRACTS[name];
}

/** Compile one recipe and expose its deterministic contrast/readability result. */
export function inspectUIThemeRecipe(
  theme: StyleTheme,
  name: UIThemeRecipeName,
  options: UIThemeRecipeInspectionOptions = {},
): UIThemeRecipeInspectionResult {
  const compilation = compileStyle({
    theme: withUIThemeGlyphs(theme),
    recipe: name,
    ...(options.state === undefined ? {} : { state: options.state }),
    ...(options.environment === undefined ? {} : { environment: options.environment }),
  });
  if (!compilation.ok) return compilation;
  const paint = compilation.value.ir.paint;
  const contrast = assessStyleContrast(
    paint.foreground,
    paint.background,
    options.minimumContrastRatio,
  );
  return contractSuccess(
    Object.freeze({
      contract: UI_THEME_RECIPE_CONTRACTS[name],
      compilation: compilation.value,
      contrast,
    }),
  );
}

function recipeVisualStates(recipe: StyleRecipe): readonly UIThemeVisualState[] {
  const states: UIThemeVisualState[] = ["base"];
  for (const variant of [...(recipe.variants ?? []), ...(recipe.compoundVariants ?? [])]) {
    for (const state of UI_THEME_STATE_KEYS) {
      if (variant.when.state?.[state] === true && !states.includes(state)) states.push(state);
    }
  }
  return Object.freeze(states);
}

function typographyRole(name: UIThemeRecipeName): UIThemeTypographyRole {
  if (name === "ui-disabled") return "muted";
  if (name === "ui-loading") return "loading";
  if (name === "ui-error") return "status";
  if (
    name === "ui-button" ||
    name === "ui-input" ||
    name === "ui-radio" ||
    name === "ui-checkbox" ||
    name === "ui-switch"
  ) {
    return "control";
  }
  return "body";
}

function createUIThemeRecipeContract(name: UIThemeRecipeName): UIThemeRecipeContract {
  return {
    name,
    className: UI_THEME_CLASS_NAMES[name],
    recipe: UI_THEME_RECIPES[name],
    states: recipeVisualStates(UI_THEME_RECIPES[name]),
    typography: typographyRole(name),
    glyph: UI_THEME_GLYPH_POLICY,
  };
}
