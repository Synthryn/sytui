import { contractSuccess, type ContractResult, type JsonValue } from "@sytui/spec";
import type {
  DeclarativeIcon,
  DeclarativeIconSet,
  DeclarativeKeyBinding,
  DeclarativeKeymap,
  DeclarativePackageResources,
  DeclarativeRecipe,
  DeclarativeRecipeVariant,
  DeclarativeSceneNode,
  DeclarativeSceneTemplate,
  DeclarativeTheme,
  DeclarativeTokenSet,
} from "./declarative-types.ts";
import {
  MAX_ICONS,
  MAX_ICON_SETS,
  MAX_KEY_BINDINGS,
  MAX_KEYMAPS,
  MAX_KEY_SEQUENCE,
  MAX_RECIPES,
  MAX_RECIPE_VARIANTS,
  MAX_SCENE_DEPTH,
  MAX_SCENE_NODES,
  MAX_SCENE_TEMPLATES,
  MAX_TOKEN_SETS,
  MAX_TOKEN_VALUES,
  MAX_THEMES,
} from "./declarative-limits.ts";
import { malformed } from "./declarative-errors.ts";
import {
  appendPath,
  firstDefinedPath,
  firstKeyMismatchPath,
  parsed,
  rejected,
  type ParseResult,
} from "./declarative-parse-support.ts";
import {
  parseIdentifierArrayAt,
  parseStringArrayAt,
  parseStringRecordAt,
} from "./declarative-manifest-fields.ts";
import {
  asObject,
  boundedArray,
  hasExactKeys,
  hasId,
  parseNullableText,
  readIdentifier,
  readNullableIdentifier,
  readString,
  readText,
  safeValue,
} from "./declarative-values.ts";

const RESOURCE_KEYS = Object.freeze([
  "iconSets",
  "keymaps",
  "recipes",
  "sceneTemplates",
  "themes",
  "tokenSets",
] as const);

export function parseResources(
  value: JsonValue,
  rootPath = "",
): ContractResult<DeclarativePackageResources> {
  const object = asObject(value);
  if (object === null) {
    return malformed("closed declarative resource collections", safeValue(value), rootPath || "/");
  }
  if (!hasExactKeys(object, RESOURCE_KEYS)) {
    return malformed(
      "closed declarative resource collections",
      safeValue(object),
      firstKeyMismatchPath(object, RESOURCE_KEYS, rootPath),
    );
  }
  const themesResult = parseThemesAt(object["themes"], appendPath(rootPath, "themes"));
  const tokenSetsResult = parseTokenSetsAt(object["tokenSets"], appendPath(rootPath, "tokenSets"));
  const keymapsResult = parseKeymapsAt(object["keymaps"], appendPath(rootPath, "keymaps"));
  const recipesResult = parseRecipesAt(object["recipes"], appendPath(rootPath, "recipes"));
  const iconSetsResult = parseIconSetsAt(object["iconSets"], appendPath(rootPath, "iconSets"));
  const sceneTemplatesResult = parseSceneTemplatesAt(
    object["sceneTemplates"],
    appendPath(rootPath, "sceneTemplates"),
  );
  const themes = themesResult.value;
  const tokenSets = tokenSetsResult.value;
  const keymaps = keymapsResult.value;
  const recipes = recipesResult.value;
  const iconSets = iconSetsResult.value;
  const sceneTemplates = sceneTemplatesResult.value;
  if (
    themes === null ||
    tokenSets === null ||
    keymaps === null ||
    recipes === null ||
    iconSets === null ||
    sceneTemplates === null
  ) {
    return malformed(
      "bounded declarative themes, tokens, keymaps, recipes, icons, and scenes",
      "invalid resources",
      firstDefinedPath([
        themesResult.path,
        tokenSetsResult.path,
        keymapsResult.path,
        recipesResult.path,
        iconSetsResult.path,
        sceneTemplatesResult.path,
      ]),
    );
  }
  const references = validateReferences(
    themes,
    tokenSets,
    keymaps,
    recipes,
    iconSets,
    sceneTemplates,
    rootPath,
  );
  if (!references.ok) return references;
  return contractSuccess(
    Object.freeze({ themes, tokenSets, keymaps, recipes, iconSets, sceneTemplates }),
  );
}
export function parseThemes(value: JsonValue): readonly DeclarativeTheme[] | null {
  return parseThemesAt(value, "").value;
}

function parseThemesAt(
  value: JsonValue | undefined,
  path: string,
): ParseResult<readonly DeclarativeTheme[]> {
  const array = boundedArray(value, MAX_THEMES);
  if (array === null) return rejected(path || "/");
  const output: DeclarativeTheme[] = [];
  for (let index = 0; index < array.length; index += 1) {
    const entry = array[index];
    const entryPath = appendPath(path, index);
    const object = asObject(entry);
    if (
      object === null ||
      !hasExactKeys(object, ["iconSetId", "id", "keymapId", "mode", "recipeIds", "tokenSetId"])
    )
      return rejected(
        object === null
          ? entryPath
          : firstKeyMismatchPath(
              object,
              ["iconSetId", "id", "keymapId", "mode", "recipeIds", "tokenSetId"],
              entryPath,
            ),
      );
    const id = readIdentifier(object, "id");
    const mode = readString(object, "mode");
    const tokenSetId = readIdentifier(object, "tokenSetId");
    const recipeIdsResult = parseIdentifierArrayAt(
      object["recipeIds"],
      MAX_RECIPES,
      appendPath(entryPath, "recipeIds"),
    );
    const iconSetId = readNullableIdentifier(object, "iconSetId");
    const keymapId = readNullableIdentifier(object, "keymapId");
    const recipeIds = recipeIdsResult.value;
    if (
      id === null ||
      tokenSetId === null ||
      recipeIds === null ||
      iconSetId === undefined ||
      keymapId === undefined
    )
      return rejected(
        firstDefinedPath([
          recipeIdsResult.path,
          id === null ? appendPath(entryPath, "id") : undefined,
          tokenSetId === null ? appendPath(entryPath, "tokenSetId") : undefined,
          iconSetId === undefined ? appendPath(entryPath, "iconSetId") : undefined,
          keymapId === undefined ? appendPath(entryPath, "keymapId") : undefined,
        ]) ?? entryPath,
      );
    if (mode !== "adaptive" && mode !== "dark" && mode !== "light")
      return rejected(appendPath(entryPath, "mode"));
    if (output.some((theme) => theme.id === id)) return rejected(appendPath(entryPath, "id"));
    output.push(Object.freeze({ id, mode, tokenSetId, recipeIds, iconSetId, keymapId }));
  }
  return parsed(Object.freeze(output));
}

export function parseTokenSets(value: JsonValue): readonly DeclarativeTokenSet[] | null {
  return parseTokenSetsAt(value, "").value;
}

function parseTokenSetsAt(
  value: JsonValue | undefined,
  path: string,
): ParseResult<readonly DeclarativeTokenSet[]> {
  const array = boundedArray(value, MAX_TOKEN_SETS);
  if (array === null) return rejected(path || "/");
  const output: DeclarativeTokenSet[] = [];
  for (let index = 0; index < array.length; index += 1) {
    const entry = array[index];
    const entryPath = appendPath(path, index);
    const object = asObject(entry);
    if (object === null || !hasExactKeys(object, ["aliases", "id", "values"]))
      return rejected(
        object === null
          ? entryPath
          : firstKeyMismatchPath(object, ["aliases", "id", "values"], entryPath),
      );
    const id = readIdentifier(object, "id");
    const valuesResult = parseStringRecordAt(
      object["values"],
      MAX_TOKEN_VALUES,
      appendPath(entryPath, "values"),
    );
    const aliasesResult = parseStringRecordAt(
      object["aliases"],
      MAX_TOKEN_VALUES,
      appendPath(entryPath, "aliases"),
    );
    const values = valuesResult.value;
    const aliases = aliasesResult.value;
    if (id === null || values === null || aliases === null)
      return rejected(
        firstDefinedPath([
          valuesResult.path,
          aliasesResult.path,
          id === null ? appendPath(entryPath, "id") : undefined,
        ]) ?? entryPath,
      );
    if (output.some((tokenSet) => tokenSet.id === id)) return rejected(appendPath(entryPath, "id"));
    output.push(Object.freeze({ id, values, aliases }));
  }
  return parsed(Object.freeze(output));
}

export function parseKeymaps(value: JsonValue): readonly DeclarativeKeymap[] | null {
  return parseKeymapsAt(value, "").value;
}

function parseKeymapsAt(
  value: JsonValue | undefined,
  path: string,
): ParseResult<readonly DeclarativeKeymap[]> {
  const array = boundedArray(value, MAX_KEYMAPS);
  if (array === null) return rejected(path || "/");
  const output: DeclarativeKeymap[] = [];
  for (let index = 0; index < array.length; index += 1) {
    const entry = array[index];
    const entryPath = appendPath(path, index);
    const object = asObject(entry);
    if (object === null || !hasExactKeys(object, ["bindings", "id"]))
      return rejected(
        object === null ? entryPath : firstKeyMismatchPath(object, ["bindings", "id"], entryPath),
      );
    const id = readIdentifier(object, "id");
    const bindingsValue = boundedArray(object["bindings"], MAX_KEY_BINDINGS);
    if (id === null || bindingsValue === null)
      return rejected(
        id === null ? appendPath(entryPath, "id") : appendPath(entryPath, "bindings"),
      );
    const bindings: DeclarativeKeyBinding[] = [];
    for (let bindingIndex = 0; bindingIndex < bindingsValue.length; bindingIndex += 1) {
      const bindingValue = bindingsValue[bindingIndex];
      const bindingPath = appendPath(appendPath(entryPath, "bindings"), bindingIndex);
      const binding = asObject(bindingValue);
      if (binding === null || !hasExactKeys(binding, ["command", "keys", "when"]))
        return rejected(
          binding === null
            ? bindingPath
            : firstKeyMismatchPath(binding, ["command", "keys", "when"], bindingPath),
        );
      const command = readIdentifier(binding, "command");
      const keysResult = parseStringArrayAt(
        binding["keys"],
        MAX_KEY_SEQUENCE,
        appendPath(bindingPath, "keys"),
      );
      const when = parseNullableText(binding, "when");
      const keys = keysResult.value;
      if (command === null || keys === null || when === undefined || keys.length === 0)
        return rejected(
          firstDefinedPath([
            keysResult.path,
            command === null ? appendPath(bindingPath, "command") : undefined,
            when === undefined ? appendPath(bindingPath, "when") : undefined,
          ]) ?? bindingPath,
        );
      bindings.push(Object.freeze({ keys, command, when }));
    }
    if (output.some((keymap) => keymap.id === id)) return rejected(appendPath(entryPath, "id"));
    output.push(Object.freeze({ id, bindings: Object.freeze(bindings) }));
  }
  return parsed(Object.freeze(output));
}

export function parseRecipes(value: JsonValue): readonly DeclarativeRecipe[] | null {
  return parseRecipesAt(value, "").value;
}

function parseRecipesAt(
  value: JsonValue | undefined,
  path: string,
): ParseResult<readonly DeclarativeRecipe[]> {
  const array = boundedArray(value, MAX_RECIPES);
  if (array === null) return rejected(path || "/");
  const output: DeclarativeRecipe[] = [];
  for (let index = 0; index < array.length; index += 1) {
    const entry = array[index];
    const entryPath = appendPath(path, index);
    const object = asObject(entry);
    if (object === null || !hasExactKeys(object, ["base", "id", "variants"]))
      return rejected(
        object === null
          ? entryPath
          : firstKeyMismatchPath(object, ["base", "id", "variants"], entryPath),
      );
    const id = readIdentifier(object, "id");
    const baseResult = parseStringRecordAt(
      object["base"],
      MAX_TOKEN_VALUES,
      appendPath(entryPath, "base"),
    );
    const variantsValue = boundedArray(object["variants"], MAX_RECIPE_VARIANTS);
    const base = baseResult.value;
    if (id === null || base === null || variantsValue === null)
      return rejected(
        firstDefinedPath([
          baseResult.path,
          id === null ? appendPath(entryPath, "id") : undefined,
          variantsValue === null ? appendPath(entryPath, "variants") : undefined,
        ]) ?? entryPath,
      );
    const variants: DeclarativeRecipeVariant[] = [];
    for (let variantIndex = 0; variantIndex < variantsValue.length; variantIndex += 1) {
      const variantValue = variantsValue[variantIndex];
      const variantPath = appendPath(appendPath(entryPath, "variants"), variantIndex);
      const variant = asObject(variantValue);
      if (variant === null || !hasExactKeys(variant, ["name", "values", "when"]))
        return rejected(
          variant === null
            ? variantPath
            : firstKeyMismatchPath(variant, ["name", "values", "when"], variantPath),
        );
      const name = readIdentifier(variant, "name");
      const when = readText(variant, "when");
      const valuesResult = parseStringRecordAt(
        variant["values"],
        MAX_TOKEN_VALUES,
        appendPath(variantPath, "values"),
      );
      const values = valuesResult.value;
      if (name === null || when === null || values === null)
        return rejected(
          firstDefinedPath([
            valuesResult.path,
            name === null ? appendPath(variantPath, "name") : undefined,
            when === null ? appendPath(variantPath, "when") : undefined,
          ]) ?? variantPath,
        );
      variants.push(Object.freeze({ name, when, values }));
    }
    if (output.some((recipe) => recipe.id === id)) return rejected(appendPath(entryPath, "id"));
    output.push(Object.freeze({ id, base, variants: Object.freeze(variants) }));
  }
  return parsed(Object.freeze(output));
}

export function parseIconSets(value: JsonValue): readonly DeclarativeIconSet[] | null {
  return parseIconSetsAt(value, "").value;
}

function parseIconSetsAt(
  value: JsonValue | undefined,
  path: string,
): ParseResult<readonly DeclarativeIconSet[]> {
  const array = boundedArray(value, MAX_ICON_SETS);
  if (array === null) return rejected(path || "/");
  const output: DeclarativeIconSet[] = [];
  for (let index = 0; index < array.length; index += 1) {
    const entry = array[index];
    const entryPath = appendPath(path, index);
    const object = asObject(entry);
    if (object === null || !hasExactKeys(object, ["icons", "id"]))
      return rejected(
        object === null ? entryPath : firstKeyMismatchPath(object, ["icons", "id"], entryPath),
      );
    const id = readIdentifier(object, "id");
    const iconsValue = boundedArray(object["icons"], MAX_ICONS);
    if (id === null || iconsValue === null)
      return rejected(id === null ? appendPath(entryPath, "id") : appendPath(entryPath, "icons"));
    const icons: DeclarativeIcon[] = [];
    for (let iconIndex = 0; iconIndex < iconsValue.length; iconIndex += 1) {
      const iconValue = iconsValue[iconIndex];
      const iconPath = appendPath(appendPath(entryPath, "icons"), iconIndex);
      const icon = asObject(iconValue);
      if (icon === null || !hasExactKeys(icon, ["ascii", "id", "unicode"]))
        return rejected(
          icon === null
            ? iconPath
            : firstKeyMismatchPath(icon, ["ascii", "id", "unicode"], iconPath),
        );
      const iconId = readIdentifier(icon, "id");
      const unicode = readText(icon, "unicode");
      const ascii = readText(icon, "ascii");
      if (iconId === null || unicode === null || ascii === null)
        return rejected(
          iconId === null
            ? appendPath(iconPath, "id")
            : unicode === null
              ? appendPath(iconPath, "unicode")
              : appendPath(iconPath, "ascii"),
        );
      if (icons.some((iconEntry) => iconEntry.id === iconId))
        return rejected(appendPath(iconPath, "id"));
      icons.push(Object.freeze({ id: iconId, unicode, ascii }));
    }
    if (output.some((iconSet) => iconSet.id === id)) return rejected(appendPath(entryPath, "id"));
    output.push(Object.freeze({ id, icons: Object.freeze(icons) }));
  }
  return parsed(Object.freeze(output));
}

export function parseSceneTemplates(value: JsonValue): readonly DeclarativeSceneTemplate[] | null {
  return parseSceneTemplatesAt(value, "").value;
}

function parseSceneTemplatesAt(
  value: JsonValue | undefined,
  path: string,
): ParseResult<readonly DeclarativeSceneTemplate[]> {
  const array = boundedArray(value, MAX_SCENE_TEMPLATES);
  if (array === null) return rejected(path || "/");
  const output: DeclarativeSceneTemplate[] = [];
  for (let index = 0; index < array.length; index += 1) {
    const entry = array[index];
    const entryPath = appendPath(path, index);
    const object = asObject(entry);
    if (object === null || !hasExactKeys(object, ["id", "root"]))
      return rejected(
        object === null ? entryPath : firstKeyMismatchPath(object, ["id", "root"], entryPath),
      );
    const id = readIdentifier(object, "id");
    const rootResult = parseSceneNodeAt(
      object["root"],
      0,
      { count: 0, ids: [] },
      appendPath(entryPath, "root"),
    );
    const root = rootResult.value;
    if (id === null || root === null)
      return rejected(
        firstDefinedPath([
          rootResult.path,
          id === null ? appendPath(entryPath, "id") : undefined,
        ]) ?? entryPath,
      );
    if (output.some((template) => template.id === id)) return rejected(appendPath(entryPath, "id"));
    output.push(Object.freeze({ id, root }));
  }
  return parsed(Object.freeze(output));
}

export function parseSceneNode(
  value: JsonValue,
  depth: number,
  state: { count: number; ids: string[] },
): DeclarativeSceneNode | null {
  return parseSceneNodeAt(value, depth, state, "").value;
}

function parseSceneNodeAt(
  value: JsonValue | undefined,
  depth: number,
  state: { count: number; ids: string[] },
  path: string,
): ParseResult<DeclarativeSceneNode> {
  if (depth >= MAX_SCENE_DEPTH || state.count >= MAX_SCENE_NODES) return rejected(path || "/");
  const object = asObject(value);
  if (
    object === null ||
    !hasExactKeys(object, ["children", "id", "kind", "label", "recipeId", "text", "value"])
  )
    return rejected(
      object === null
        ? path || "/"
        : firstKeyMismatchPath(
            object,
            ["children", "id", "kind", "label", "recipeId", "text", "value"],
            path,
          ),
    );
  const id = readIdentifier(object, "id");
  const kind = readString(object, "kind");
  const text = parseNullableText(object, "text");
  const label = parseNullableText(object, "label");
  const valueText = parseNullableText(object, "value");
  const recipeId = readNullableIdentifier(object, "recipeId");
  const children = boundedArray(object["children"], MAX_SCENE_NODES);
  const fields = validSceneNodeFields(
    { id, kind, text, label, valueText, recipeId, children },
    state,
  );
  if (fields === null) {
    return rejected(
      sceneNodeFieldPath({ id, kind, text, label, valueText, recipeId, children }, path, state),
    );
  }
  state.count += 1;
  state.ids.push(fields.id);
  const parsedChildren: DeclarativeSceneNode[] = [];
  for (let index = 0; index < fields.children.length; index += 1) {
    const child = fields.children[index];
    const childResult = parseSceneNodeAt(
      child,
      depth + 1,
      state,
      appendPath(appendPath(path, "children"), index),
    );
    if (childResult.value === null)
      return rejected(childResult.path ?? appendPath(appendPath(path, "children"), index));
    parsedChildren.push(childResult.value);
  }
  return parsed(
    Object.freeze({
      id: fields.id,
      kind: fields.kind,
      text: fields.text,
      label: fields.label,
      value: fields.valueText,
      recipeId: fields.recipeId,
      children: Object.freeze(parsedChildren),
    }),
  );
}

interface SceneNodeFields {
  readonly id: string | null;
  readonly kind: string | null;
  readonly text: string | null | undefined;
  readonly label: string | null | undefined;
  readonly valueText: string | null | undefined;
  readonly recipeId: string | null | undefined;
  readonly children: readonly JsonValue[] | null;
}

interface ValidSceneNodeFields {
  readonly id: string;
  readonly kind: DeclarativeSceneNode["kind"];
  readonly text: string | null;
  readonly label: string | null;
  readonly valueText: string | null;
  readonly recipeId: string | null;
  readonly children: readonly JsonValue[];
}

function validSceneNodeFields(
  fields: SceneNodeFields,
  state: { readonly ids: readonly string[] },
): ValidSceneNodeFields | null {
  if (fields.id === null || state.ids.includes(fields.id)) return null;
  if (fields.kind === null || !isSceneNodeKind(fields.kind)) return null;
  if (fields.text === undefined || fields.label === undefined || fields.valueText === undefined) {
    return null;
  }
  if (fields.recipeId === undefined || fields.children === null) return null;
  return {
    id: fields.id,
    kind: fields.kind,
    text: fields.text,
    label: fields.label,
    valueText: fields.valueText,
    recipeId: fields.recipeId,
    children: fields.children,
  };
}

function sceneNodeFieldPath(
  fields: SceneNodeFields,
  path: string,
  state: { readonly ids: readonly string[] },
): string {
  return (
    firstDefinedPath([
      fields.id === null ? appendPath(path, "id") : undefined,
      fields.kind === null || !isSceneNodeKind(fields.kind) ? appendPath(path, "kind") : undefined,
      fields.text === undefined ? appendPath(path, "text") : undefined,
      fields.label === undefined ? appendPath(path, "label") : undefined,
      fields.valueText === undefined ? appendPath(path, "value") : undefined,
      fields.recipeId === undefined ? appendPath(path, "recipeId") : undefined,
      fields.children === null ? appendPath(path, "children") : undefined,
      fields.id !== null && state.ids.includes(fields.id) ? appendPath(path, "id") : undefined,
    ]) ?? path
  );
}

function isSceneNodeKind(value: string): value is DeclarativeSceneNode["kind"] {
  return (
    value === "input" ||
    value === "list" ||
    value === "slot" ||
    value === "text" ||
    value === "view"
  );
}

export function validateReferences(
  themes: readonly DeclarativeTheme[],
  tokenSets: readonly DeclarativeTokenSet[],
  keymaps: readonly DeclarativeKeymap[],
  recipes: readonly DeclarativeRecipe[],
  iconSets: readonly DeclarativeIconSet[],
  sceneTemplates: readonly DeclarativeSceneTemplate[],
  rootPath = "",
): ContractResult<null> {
  for (let index = 0; index < themes.length; index += 1) {
    const theme = themes[index];
    if (theme === undefined) continue;
    const themePath = appendPath(appendPath(rootPath, "themes"), index);
    const missingReference = missingThemeReference(theme, tokenSets, keymaps, iconSets);
    if (missingReference !== null) {
      return malformed(
        "declarative references to existing resources",
        theme.id,
        appendPath(themePath, missingReference),
      );
    }
    const missingRecipeIndex = theme.recipeIds.findIndex((recipeId) => !hasId(recipes, recipeId));
    if (missingRecipeIndex >= 0) {
      return malformed(
        "declarative references to existing recipes",
        theme.id,
        appendPath(appendPath(themePath, "recipeIds"), missingRecipeIndex),
      );
    }
  }
  for (let index = 0; index < sceneTemplates.length; index += 1) {
    const template = sceneTemplates[index];
    if (template === undefined) continue;
    const templatePath = appendPath(appendPath(rootPath, "sceneTemplates"), index);
    const missingRecipePath = findMissingSceneRecipePath(
      template.root,
      recipes,
      appendPath(templatePath, "root"),
    );
    if (missingRecipePath !== undefined) {
      return malformed("scene recipes declared by the package", template.id, missingRecipePath);
    }
  }
  return contractSuccess(null);
}

function missingThemeReference(
  theme: DeclarativeTheme,
  tokenSets: readonly DeclarativeTokenSet[],
  keymaps: readonly DeclarativeKeymap[],
  iconSets: readonly DeclarativeIconSet[],
): string | null {
  if (!hasId(tokenSets, theme.tokenSetId)) return "tokenSetId";
  if (theme.iconSetId !== null && !hasId(iconSets, theme.iconSetId)) return "iconSetId";
  if (theme.keymapId !== null && !hasId(keymaps, theme.keymapId)) return "keymapId";
  return null;
}

function findMissingSceneRecipePath(
  node: DeclarativeSceneNode,
  recipes: readonly DeclarativeRecipe[],
  path: string,
): string | undefined {
  if (node.recipeId !== null && !hasId(recipes, node.recipeId)) {
    return appendPath(path, "recipeId");
  }
  for (let index = 0; index < node.children.length; index += 1) {
    const child = node.children[index];
    if (child === undefined) continue;
    const childPath = findMissingSceneRecipePath(
      child,
      recipes,
      appendPath(appendPath(path, "children"), index),
    );
    if (childPath !== undefined) return childPath;
  }
  return undefined;
}

export function sceneHasMissingRecipe(
  node: DeclarativeSceneNode,
  recipes: readonly DeclarativeRecipe[],
): boolean {
  return (
    (node.recipeId !== null && !hasId(recipes, node.recipeId)) ||
    node.children.some((child) => sceneHasMissingRecipe(child, recipes))
  );
}
