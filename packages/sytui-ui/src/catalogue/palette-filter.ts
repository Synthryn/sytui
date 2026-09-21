import type { CommandPaletteItem } from "./palette.ts";
import {
  MAX_COMMAND_PALETTE_ITEMS,
  MAX_COMMAND_PALETTE_KEYWORDS,
  MAX_COMMAND_PALETTE_QUERY_LENGTH,
  MAX_COMMAND_PALETTE_QUERY_TOKENS,
  MAX_COMMAND_PALETTE_RESULTS,
  MAX_COMMAND_PALETTE_TEXT_LENGTH,
} from "./palette-utils.ts";

/** Filter and rank palette entries without mutating the caller-owned list. */
export function filterCommandPaletteItems(
  items: readonly CommandPaletteItem[],
  query: string,
  maxResults = MAX_COMMAND_PALETTE_RESULTS,
): readonly CommandPaletteItem[] {
  const limit = boundedLimit(maxResults, MAX_COMMAND_PALETTE_RESULTS, MAX_COMMAND_PALETTE_RESULTS);
  const boundedItems = items.slice(0, MAX_COMMAND_PALETTE_ITEMS);
  const tokens = tokenize(query);
  if (tokens.length === 0) return boundedItems.slice(0, limit);

  const matches: Array<{
    readonly item: CommandPaletteItem;
    readonly score: number;
    readonly index: number;
  }> = [];
  for (let index = 0; index < boundedItems.length; index += 1) {
    const item = boundedItems[index];
    if (item === undefined) continue;
    const score = itemScore(item, tokens);
    if (score !== undefined) matches.push({ item, score, index });
  }
  matches.sort((left, right) => left.score - right.score || left.index - right.index);
  return matches.slice(0, limit).map((match) => match.item);
}

export function normalizeQuery(value: string): string {
  return value.replace(/[\r\n]+/gu, " ").slice(0, MAX_COMMAND_PALETTE_QUERY_LENGTH);
}

function itemScore(item: CommandPaletteItem, tokens: readonly string[]): number | undefined {
  const fields = [
    item.label,
    item.description,
    item.commandId,
    ...(item.keywords ?? []).slice(0, MAX_COMMAND_PALETTE_KEYWORDS),
  ]
    .filter((field): field is string => field !== undefined)
    .map(normalizeSearchText);
  let total = 0;
  for (const token of tokens) {
    let best: number | undefined;
    for (const field of fields) {
      const score = fuzzyTokenScore(token, field);
      if (score !== undefined && (best === undefined || score < best)) best = score;
    }
    if (best === undefined) return undefined;
    total += best;
  }
  return total;
}

function fuzzyTokenScore(token: string, source: string): number | undefined {
  const candidate = source;
  if (token.length === 0 || candidate.length === 0) return undefined;
  if (candidate === token) return -100_000;
  const directIndex = candidate.indexOf(token);
  if (directIndex >= 0) {
    const boundaryBonus =
      directIndex === 0 || isBoundary(candidate[directIndex - 1] ?? "") ? -1_000 : 0;
    return boundaryBonus + directIndex * 2 + token.length - candidate.length / 10_000;
  }

  let tokenIndex = 0;
  let previousIndex = -1;
  let score = 10_000;
  for (let index = 0; index < candidate.length && tokenIndex < token.length; index += 1) {
    if (candidate[index] !== token[tokenIndex]) continue;
    const contiguous = previousIndex === index - 1;
    score -= contiguous ? 30 : 4;
    if (index === 0 || isBoundary(candidate[index - 1] ?? "")) score -= 12;
    score += index;
    previousIndex = index;
    tokenIndex += 1;
  }
  return tokenIndex === token.length ? score : undefined;
}

function tokenize(query: string): readonly string[] {
  return normalizeSearchText(query)
    .split(/[\s/]+/u)
    .filter((token) => token.length > 0)
    .slice(0, MAX_COMMAND_PALETTE_QUERY_TOKENS);
}

function normalizeSearchText(value: string): string {
  return value.slice(0, MAX_COMMAND_PALETTE_TEXT_LENGTH).toLowerCase();
}

function isBoundary(value: string): boolean {
  return /[\s_\-.:(/]/u.test(value);
}

function boundedLimit(value: number, fallback: number, maximum: number): number {
  if (!Number.isFinite(value) || !Number.isInteger(value)) return fallback;
  return Math.min(maximum, Math.max(1, value));
}
