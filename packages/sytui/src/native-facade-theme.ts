import { DEFAULT_THEME, type StyleEnvironment, type StyleTheme } from "@sytui/core";
import { resolveViewportElement, type RenderContext } from "@sytui/jsx";

import type { UIElement, UIViewport } from "./public-types.ts";
import { lowerNativeElement } from "./native-facade-input.ts";

/**
 * Resolve semantic glyphs before a public tree crosses into the native
 * retained scene. Native nodes retain display text, not theme registries.
 */
export function projectNativeRoot(
  element: UIElement,
  theme: StyleTheme,
  styleEnvironment: StyleEnvironment,
  viewport: UIViewport,
): UIElement {
  const context: RenderContext = Object.freeze({ viewport });
  const projected = projectNativeGlyphs(element, theme, styleEnvironment, context);
  return projected.kind === "text" && projected.children.length === 0
    ? projected
    : lowerNativeElement(projected);
}

function projectNativeGlyphs(
  element: UIElement,
  theme: StyleTheme,
  styleEnvironment: StyleEnvironment,
  context: RenderContext,
): UIElement {
  const mode = theme.mode === "adaptive" ? (styleEnvironment.colorScheme ?? "dark") : theme.mode;
  const branch = theme.branches?.[mode];
  const glyphs =
    branch?.glyphs === undefined ? theme.glyphs : { ...theme.glyphs, ...branch.glyphs };
  return projectNativeGlyphsWithRegistry(element, styleEnvironment.ascii === true, glyphs, context);
}

function projectNativeGlyphsWithRegistry(
  element: UIElement,
  ascii: boolean,
  glyphs: Readonly<Record<string, { readonly unicode: string; readonly ascii: string }>>,
  context: RenderContext,
): UIElement {
  const resolved = resolveViewportElement(element, context);
  let props = resolved.props;
  const responsive = responsiveProps(resolved, context.viewport.columns < 40);
  if (responsive !== resolved.props) props = responsive;
  const glyph = resolved.kind === "text" ? props.glyph : undefined;
  const text = resolved.kind === "text" ? props.text : undefined;
  if (typeof glyph === "string" && typeof text === "string") {
    const resolvedText = nativeThemeGlyphText(text, ascii, glyph, glyphs);
    if (resolvedText !== text) props = Object.freeze({ ...props, text: resolvedText });
  }
  let children = resolved.children;
  const projectedChildren = resolved.children.map((child) =>
    projectNativeGlyphsWithRegistry(child, ascii, glyphs, context),
  );
  if (projectedChildren.some((child, index) => child !== resolved.children[index])) {
    children = Object.freeze(projectedChildren);
  }
  if (props === resolved.props && children === resolved.children) return resolved;
  return Object.freeze({ ...resolved, props, children });
}

function responsiveProps(element: UIElement, narrow: boolean): UIElement["props"] {
  const responsive = recordValue(element.props.responsive);
  if (responsive === null) return element.props;
  const name = (key: string): string | null => {
    const responsiveName = narrow ? `narrow${capitalize(key)}` : `wide${capitalize(key)}`;
    return stringValue(responsive?.[responsiveName]) ?? stringValue(element.props[key]);
  };
  const values: { [key: string]: UIElement["props"][string] } = { ...element.props };
  switch (element.kind) {
    case "input":
      if (name("value") !== null) values.value = name("value");
      break;
    case "text":
      if (name("text") !== null) values.text = name("text");
      break;
    case "view":
      if (name("label") !== null) values.label = name("label");
      break;
    case "custom-surface":
    case "fragment":
    case "overlay":
    case "portal":
    case "scroll-area":
      break;
    default:
      break;
  }
  return Object.freeze(values);
}

function recordValue(
  value: UIElement["props"][string] | undefined,
): Readonly<Record<string, UIElement["props"][string]>> | null {
  return isRecordValue(value) ? value : null;
}

function isRecordValue(
  value: UIElement["props"][string] | undefined,
): value is Readonly<Record<string, UIElement["props"][string]>> {
  return (
    value !== undefined && typeof value === "object" && value !== null && !Array.isArray(value)
  );
}

function stringValue(value: UIElement["props"][string] | undefined): string | null {
  return typeof value === "string" ? value : null;
}

function capitalize(value: string): string {
  return `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`;
}

function nativeThemeGlyphText(
  text: string,
  ascii: boolean,
  name: string,
  glyphs: Readonly<Record<string, { readonly unicode: string; readonly ascii: string }>>,
): string {
  const glyph = glyphs[name];
  if (glyph === undefined || glyph.unicode.length === 0 || glyph.ascii.length === 0) {
    throw new Error(`native projection received an invalid theme glyph: ${name}`);
  }
  if (containsTerminalControl(glyph.unicode) || containsTerminalControl(glyph.ascii)) {
    throw new Error(`native projection received a terminal control in theme glyph: ${name}`);
  }
  const resolved = ascii ? glyph.ascii : glyph.unicode;
  let output = text.split(glyph.unicode).join(resolved);
  const defaultGlyph = DEFAULT_THEME.glyphs[name];
  if (defaultGlyph !== undefined && defaultGlyph.unicode !== glyph.unicode) {
    output = output.split(defaultGlyph.unicode).join(resolved);
  }
  return output;
}

function containsTerminalControl(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code !== undefined && (code <= 0x1f || (code >= 0x7f && code <= 0x9f))) return true;
  }
  return false;
}
