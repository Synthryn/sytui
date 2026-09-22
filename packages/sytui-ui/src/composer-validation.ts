import { boundedGraphemePrefix } from "@sytui/controllers";
import {
  DEFAULT_COMPOSER_HEIGHT,
  MAX_COMPOSER_TOOLS,
  type ComposerTool,
} from "./composer-model.ts";

export function boundedTools(tools: readonly ComposerTool[] | undefined): readonly ComposerTool[] {
  if (tools === undefined || tools.length === 0) return [];
  return Object.freeze(
    tools.slice(0, MAX_COMPOSER_TOOLS).map((tool) => Object.freeze({ ...tool })),
  );
}

export function boundedHeight(value: number): number {
  if (!Number.isSafeInteger(value)) return DEFAULT_COMPOSER_HEIGHT;
  return Math.max(1, Math.min(128, value));
}

export function compactHeight(
  value: string | undefined,
  controllerValue: string | undefined,
): number {
  const source = controllerValue ?? value;
  if (source === undefined || source.length === 0) return DEFAULT_COMPOSER_HEIGHT;
  return Math.max(1, Math.min(2, source.split(/\r?\n/gu).length));
}

export function boundedOptional(value: string | undefined, maximum: number): string | undefined {
  if (value === undefined) return undefined;
  const bounded = boundedText(value, maximum, "");
  return bounded.length === 0 ? undefined : bounded;
}

export function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  const source = value === undefined ? fallback : value.replace(/[\r\n]+/gu, " ").trim();
  if (source.length === 0) return fallback;
  if (source.length <= maximum) return source;
  return boundedGraphemePrefix(source, maximum);
}
