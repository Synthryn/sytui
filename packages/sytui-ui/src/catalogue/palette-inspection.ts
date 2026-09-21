import {
  formatCommandConflict,
  MAX_INTERACTION_BINDINGS,
  type CommandConflictDiagnostic,
} from "@sytui/core";

import type { CommandPaletteInspection, CommandPaletteItem } from "./palette.ts";
import {
  MAX_COMMAND_PALETTE_CONFLICTS,
  MAX_COMMAND_PALETTE_ITEMS,
  MAX_COMMAND_PALETTE_ROUTES,
  MAX_COMMAND_PALETTE_TEXT_LENGTH,
  boundedText,
} from "./palette-utils.ts";

/** Project one immutable command inspection into palette entries. */
export function commandPaletteItemsFromInspection(
  inspection: CommandPaletteInspection,
): readonly CommandPaletteItem[] {
  const layerByCommand = new Map<string, { readonly id: string; readonly disabled: boolean }>();
  const layers = inspection.layers ?? [];
  let remainingBindings = MAX_INTERACTION_BINDINGS;
  let remainingCommands = MAX_COMMAND_PALETTE_ITEMS;
  for (let layerIndex = 0; layerIndex < layers.length; layerIndex += 1) {
    if (layerIndex >= MAX_COMMAND_PALETTE_ITEMS || remainingCommands === 0) break;
    const layer = layers[layerIndex];
    if (layer === undefined) continue;

    // Build the disabled lookup once per layer. The previous per-command
    // scan made a large inspection quadratic in command/binding count.
    const disabledCommandIds = new Set<string>();
    const bindingLimit = Math.min(layer.bindings.length, remainingBindings);
    for (let bindingIndex = 0; bindingIndex < bindingLimit; bindingIndex += 1) {
      const binding = layer.bindings[bindingIndex];
      if (binding?.disabled) disabledCommandIds.add(binding.commandId);
    }
    remainingBindings -= bindingLimit;

    const commandLimit = Math.min(layer.commandIds.length, remainingCommands);
    for (let commandIndex = 0; commandIndex < commandLimit; commandIndex += 1) {
      const commandId = layer.commandIds[commandIndex];
      if (commandId === undefined) continue;
      const key = boundedText(commandId, MAX_COMMAND_PALETTE_TEXT_LENGTH, "command");
      if (!layerByCommand.has(key)) {
        layerByCommand.set(key, { id: layer.id, disabled: disabledCommandIds.has(commandId) });
      }
    }
    remainingCommands -= commandLimit;
  }
  const conflicts = conflictDescriptions(inspection.diagnostics ?? []);
  const items: CommandPaletteItem[] = [];
  for (const entry of inspection.legend.slice(0, MAX_COMMAND_PALETTE_ITEMS)) {
    const commandId = boundedText(entry.commandId, MAX_COMMAND_PALETTE_TEXT_LENGTH, "command");
    const layer = layerByCommand.get(commandId);
    const keys = entry.routes
      .slice(0, MAX_COMMAND_PALETTE_ROUTES)
      .map((route) => boundedText(route.display, MAX_COMMAND_PALETTE_TEXT_LENGTH, "unbound"));
    const entryConflicts = conflicts.get(commandId);
    const itemLayer = boundedText(
      entry.layer || layer?.id,
      MAX_COMMAND_PALETTE_TEXT_LENGTH,
      "default",
    );
    const description = paletteMetadataDescription(itemLayer, keys, entryConflicts);
    items.push({
      id: commandId,
      label: boundedText(entry.label, MAX_COMMAND_PALETTE_TEXT_LENGTH, "command"),
      ...(description === undefined ? {} : { description }),
      keywords: [commandId, itemLayer, ...keys],
      layer: itemLayer,
      keys,
      ...(entryConflicts === undefined ? {} : { conflicts: entryConflicts }),
      disabled: entry.disabled || entry.active === false || layer?.disabled === true,
      commandId,
    });
  }
  return Object.freeze(items);
}

function conflictDescriptions(
  diagnostics: readonly CommandConflictDiagnostic[],
): ReadonlyMap<string, readonly string[]> {
  const byCommand = new Map<string, string[]>();
  for (const diagnostic of diagnostics.slice(0, MAX_COMMAND_PALETTE_ITEMS)) {
    const summary = boundedText(
      formatCommandConflict(diagnostic),
      MAX_COMMAND_PALETTE_TEXT_LENGTH,
      "command conflict",
    );
    for (const commandId of [diagnostic.winner, diagnostic.loser]) {
      const key = boundedText(commandId, MAX_COMMAND_PALETTE_TEXT_LENGTH, "command");
      const current = byCommand.get(key);
      if (current === undefined) byCommand.set(key, [summary]);
      else if (current.length < MAX_COMMAND_PALETTE_CONFLICTS && !current.includes(summary))
        current.push(summary);
    }
  }
  return byCommand;
}

function paletteMetadataDescription(
  layer: string,
  keys: readonly string[],
  conflicts: readonly string[] | undefined,
): string | undefined {
  const metadata = [
    layer.length > 0 ? layer : undefined,
    keys.length > 0 ? keys.join(", ") : undefined,
    conflicts === undefined
      ? undefined
      : `${conflicts.length} conflict${conflicts.length === 1 ? "" : "s"}`,
  ].filter((value): value is string => value !== undefined);
  return metadata.length === 0 ? undefined : metadata.join(" · ");
}

export function mergeCommandPaletteItems(
  callerItems: readonly CommandPaletteItem[],
  inspectedItems: readonly CommandPaletteItem[],
): readonly CommandPaletteItem[] {
  const merged = callerItems.slice(0, MAX_COMMAND_PALETTE_ITEMS).map((item) => ({ ...item }));
  const indexById = new Map<string, number>();
  for (let index = 0; index < merged.length; index += 1) {
    const item = merged[index];
    if (item !== undefined && !indexById.has(String(item.id)))
      indexById.set(String(item.id), index);
  }
  for (const inspected of inspectedItems) {
    if (merged.length >= MAX_COMMAND_PALETTE_ITEMS) break;
    const key = String(inspected.id);
    const existingIndex = indexById.get(key);
    if (existingIndex === undefined) {
      indexById.set(key, merged.length);
      merged.push({ ...inspected });
      continue;
    }
    const existing = merged[existingIndex];
    if (existing === undefined) continue;
    merged[existingIndex] = {
      ...inspected,
      ...existing,
      description: existing.description ?? inspected.description,
      keywords: mergeStrings(existing.keywords, inspected.keywords),
      layer: existing.layer ?? inspected.layer,
      keys: existing.keys ?? inspected.keys,
      conflicts: mergeStrings(existing.conflicts, inspected.conflicts),
      disabled: existing.disabled === true || inspected.disabled === true,
      commandId: existing.commandId ?? inspected.commandId,
    };
  }
  return merged;
}

function mergeStrings(
  first: readonly string[] | undefined,
  second: readonly string[] | undefined,
): readonly string[] | undefined {
  if (first === undefined) return second;
  if (second === undefined) return first;
  const merged = [...first];
  for (const value of second) if (!merged.includes(value)) merged.push(value);
  return merged;
}

export function inspectedPaletteItems(
  inspection: CommandPaletteInspection | undefined,
): readonly CommandPaletteItem[] {
  return inspection === undefined ? [] : commandPaletteItemsFromInspection(inspection);
}
