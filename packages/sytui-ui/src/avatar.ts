import { boundedGraphemePrefix } from "@sytui/controllers";
import { View as NativeView, type UIChild, type UICommonProps, type UIElement } from "@sytui/jsx";

import { cells, mergeLayout, mergeUIStyle, withRole } from "./component-helpers.ts";
import { applyPartStyle, applyPartStyleToChild, cleanProps } from "./component-utils.ts";
import type { CatalogueComponent, UIPartStyles } from "./component-types.ts";
import { Image, type ImageCrop, type ImageFit, type MediaSource } from "./media.ts";
import { Text } from "./controls.ts";
import { mergeUIClassName } from "./theme.ts";

export const DEFAULT_AVATAR_SIZE = 2;
/**
 * A cell is about twice as tall as it is wide, so `size` rows need `size * 2`
 * columns to paint a circle or a square instead of a tall ellipse.
 */
const AVATAR_CELL_ASPECT = 2;
const MIN_ROUND_AVATAR_SIZE = 3;
export const MAX_AVATAR_SIZE = 256;
export const MAX_AVATAR_FALLBACK_LENGTH = 2;
export const MAX_AVATAR_LABEL_LENGTH = 4_096;

/** Identity-oriented status values stay independent from any user model. */
export type AvatarStatus =
  | "online"
  | "offline"
  | "away"
  | "busy"
  | "unknown"
  | "default"
  | "accent"
  | "info"
  | "success"
  | "warning"
  | "danger";

export type AvatarShape = "circle" | "square";
export type AvatarPartStyles = UIPartStyles<"root" | "image" | "fallback" | "status" | "badge">;

/** A bounded image identity surface with cell-safe fallback content. */
export interface AvatarProps extends UICommonProps {
  readonly alt?: string;
  readonly label?: string;
  readonly source?: MediaSource;
  readonly fit?: ImageFit;
  readonly crop?: ImageCrop;
  readonly loading?: boolean;
  readonly error?: string;
  readonly loadingLabel?: string;
  readonly errorLabel?: string;
  readonly fallback?: string;
  readonly initials?: string;
  /** A caller-owned icon shown when the image path is unavailable. */
  readonly icon?: UIChild;
  readonly status?: AvatarStatus;
  readonly statusLabel?: string;
  /** A caller-owned compact marker kept outside the identity data model. */
  readonly badge?: UIChild;
  readonly size?: number;
  readonly shape?: AvatarShape;
  readonly noColor?: boolean;
  readonly partStyles?: AvatarPartStyles;
}

export const Avatar: CatalogueComponent<AvatarProps> = (props: AvatarProps): UIElement => {
  const {
    children,
    className: sourceClassName,
    semantics: sourceSemantics,
    style: sourceStyle,
    bindings,
    id,
    stacking,
    alt: sourceAlt,
    label: sourceLabel,
    source,
    fit,
    crop,
    loading = false,
    error,
    loadingLabel,
    errorLabel,
    fallback,
    initials,
    icon,
    status: sourceStatus,
    statusLabel,
    badge,
    size: sourceSize,
    shape: sourceShape = "circle",
    noColor = false,
    partStyles,
    ...rest
  } = props;
  const size = boundedAvatarSize(sourceSize);
  const columns = size * AVATAR_CELL_ASPECT;
  const shape = avatarShape(sourceShape);
  const status = normalizedAvatarStatus(sourceStatus);
  const alt = boundedAvatarText(sourceAlt ?? sourceLabel, "avatar");
  const fallbackText = avatarFallbackText(initials, fallback, alt, columns);
  const image = Image({
    ...rest,
    alt,
    bounds: { columns, rows: size },
    crop,
    error,
    errorLabel,
    fit,
    cellFallback: fallbackText,
    loading,
    loadingLabel,
    semantics: sourceSemantics,
    source,
  });
  const imageContent = image.children[0];
  const imageChild =
    imageContent?.props["image.source"] === undefined
      ? fallbackTextElement(fallbackText)
      : imageContent;
  const content = avatarContent(imageChild, icon, noColor, partStyles);
  const statusChild = avatarStatusChild(status, noColor, partStyles?.status);
  const badgeChild = applyPartStyleToChild(badge, partStyles?.badge);
  const avatarChildren = avatarChildList(content, statusChild, badgeChild, children);

  const authoredRootStyle = mergeUIStyle(sourceStyle, partStyles?.root?.style);
  const rootStyle = mergeLayout(authoredRootStyle, {
    direction: authoredRootStyle?.layout?.direction ?? "row",
    align: authoredRootStyle?.layout?.align ?? avatarAlign(size),
    justify: authoredRootStyle?.layout?.justify ?? "center",
    height: cells(size),
    overflow: "clip",
    width: cells(columns),
  });
  const semantics = avatarSemantics(sourceSemantics, image, alt, status, statusLabel);
  const defaultClassName = mergeUIClassName(
    avatarClassName(noColor, authoredRootStyle),
    avatarRadius(shape, size),
  );
  return NativeView(
    cleanProps({
      ...rest,
      ...(id === undefined ? {} : { id }),
      ...(stacking === undefined ? {} : { stacking }),
      children: avatarChildren,
      className: mergeUIClassName(
        mergeUIClassName(defaultClassName, sourceClassName),
        partStyles?.root?.className,
      ),
      label: alt,
      style: rootStyle,
      semantics,
      bindings,
    }),
  );
};

/**
 * Centre the label vertically. A one-row label in a two-row box has a half-row
 * remainder that the layout currently drops together with the text, so that
 * size keeps the label on its first row.
 */
function avatarAlign(size: number): "center" | "start" {
  return size === 2 ? "start" : "center";
}

/**
 * A circle needs a row above and below its label: rounding a surface whose label
 * sits on its first or last row makes the renderer draw the label twice, so
 * the one- and two-row sizes stay square-cornered.
 */
function avatarRadius(shape: AvatarShape, size: number): string {
  return shape === "circle" && size >= MIN_ROUND_AVATAR_SIZE ? "rounded-full" : "rounded-none";
}

function avatarShape(value: AvatarShape | undefined): AvatarShape {
  return value === "square" ? "square" : "circle";
}

function normalizedAvatarStatus(value: unknown): AvatarStatus | undefined {
  return isAvatarStatus(value) ? value : undefined;
}

function avatarContent(
  imageChild: UIElement,
  icon: UIChild | undefined,
  noColor: boolean,
  partStyles: AvatarPartStyles | undefined,
): UIChild {
  return imageChild.props["image.source"] !== undefined
    ? applyPartStyle(imageChild, partStyles?.image)
    : fallbackChild(icon, imageChild, noColor, partStyles?.fallback);
}

function avatarChildList(
  content: UIChild,
  status: UIElement | undefined,
  badge: UIChild | undefined,
  children: UIChild | undefined,
): UIChild[] {
  const values: UIChild[] = [content];
  if (status !== undefined) values.push(status);
  if (badge !== undefined) values.push(badge);
  if (children !== undefined) values.push(children);
  return values;
}

function avatarClassName(noColor: boolean, style: UICommonProps["style"]): string {
  return noColor || style?.recipe !== undefined ? "row bold" : "row bold bg-surface fg-text";
}

function boundedAvatarSize(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return DEFAULT_AVATAR_SIZE;
  return Math.max(1, Math.min(MAX_AVATAR_SIZE, value));
}

function boundedAvatarText(value: unknown, fallback: string): string {
  const normalized =
    typeof value === "string" ? stripTerminalControls(value.replace(/[\r\n]+/gu, " ")).trim() : "";
  if (normalized.length === 0) return fallback;
  return normalized.length <= MAX_AVATAR_LABEL_LENGTH
    ? normalized
    : boundedGraphemePrefix(normalized, MAX_AVATAR_LABEL_LENGTH);
}

function avatarFallbackText(
  initials: string | undefined,
  fallback: string | undefined,
  alt: string,
  size: number,
): string {
  const requested = firstText(initials, fallback, alt);
  return boundedGraphemePrefix(requested, Math.min(size, MAX_AVATAR_FALLBACK_LENGTH)) || alt;
}

function firstText(...values: readonly (string | undefined)[]): string {
  for (const value of values) {
    const normalized = boundedAvatarText(value, "");
    if (normalized.length > 0) return normalized;
  }
  return "avatar";
}

function fallbackChild(
  icon: UIChild | undefined,
  imageChild: UIElement,
  noColor: boolean,
  part: AvatarPartStyles["fallback"],
): UIChild {
  if (icon !== undefined) {
    const styled = applyPartStyleToChild(icon, part);
    if (styled !== undefined && styled !== null && styled !== false) return styled;
  }
  const fallback = noColor
    ? Text({ text: typeof imageChild.props.text === "string" ? imageChild.props.text : "avatar" })
    : imageChild;
  return applyPartStyle(fallback, part);
}

function fallbackTextElement(text: string): UIElement {
  return Text({ text });
}

function avatarStatusChild(
  status: AvatarStatus | undefined,
  noColor: boolean,
  part: AvatarPartStyles["status"],
): UIElement | undefined {
  if (status === undefined) return undefined;
  const marker = statusMarker(status, noColor);
  const tone = noColor ? "default" : statusTone(status);
  return applyPartStyle(Text({ text: marker, tone }), part);
}

function statusMarker(status: AvatarStatus, noColor: boolean): string {
  if (!noColor) {
    return status === "online" || status === "success"
      ? "●"
      : status === "offline" || status === "default"
        ? "○"
        : status === "away" || status === "warning"
          ? "◐"
          : status === "busy" || status === "danger"
            ? "×"
            : status === "unknown" || status === "info" || status === "accent"
              ? "?"
              : "?";
  }
  return status === "online" || status === "success"
    ? "+"
    : status === "offline" || status === "default"
      ? "-"
      : status === "away" || status === "warning"
        ? "~"
        : status === "busy" || status === "danger"
          ? "!"
          : "?";
}

function statusTone(status: AvatarStatus): "default" | "accent" | "danger" | "success" {
  return status === "online" || status === "success"
    ? "success"
    : status === "busy" || status === "danger"
      ? "danger"
      : status === "away" || status === "warning"
        ? "accent"
        : "default";
}

function avatarSemantics(
  source: UICommonProps["semantics"],
  image: UIElement,
  alt: string,
  status: AvatarStatus | undefined,
  statusLabel: string | undefined,
): UICommonProps["semantics"] {
  const imageSemantics = readImageSemantics(image.props.semantics);
  const sourceDescription = imageSemantics?.description;
  const safeStatusLabel =
    status === undefined ? undefined : boundedAvatarText(statusLabel, statusDescription(status));
  const description = [sourceDescription, safeStatusLabel]
    .filter((value): value is string => value !== undefined && value.length > 0)
    .join("; ");
  return withRole(
    {
      ...source,
      name: source?.name ?? imageSemantics?.name ?? alt,
      value: source?.value ?? imageSemantics?.value ?? alt,
      ...(description.length === 0 ? {} : { description }),
    },
    "region",
    alt,
  );
}

interface ImageSemantics {
  readonly name?: string;
  readonly description?: string;
  readonly value?: string;
}

function readImageSemantics(value: unknown): ImageSemantics {
  if (!isRecord(value)) return {};
  const record = value;
  return {
    description: typeof record.description === "string" ? record.description : undefined,
    name: typeof record.name === "string" ? record.name : undefined,
    value: typeof record.value === "string" ? record.value : undefined,
  };
}

function statusDescription(status: AvatarStatus): string {
  return status === "default" ? "offline" : status;
}

function isAvatarStatus(value: unknown): value is AvatarStatus {
  return (
    value === "online" ||
    value === "offline" ||
    value === "away" ||
    value === "busy" ||
    value === "unknown" ||
    value === "default" ||
    value === "accent" ||
    value === "info" ||
    value === "success" ||
    value === "warning" ||
    value === "danger"
  );
}

function stripTerminalControls(value: string): string {
  return Array.from(value)
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return !(codePoint < 0x20 || codePoint === 0x7f || (codePoint >= 0x80 && codePoint <= 0x9f));
    })
    .join("");
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
