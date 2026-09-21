import {
  type CommandContext,
  type CommandKeymapInspection,
  type CommandRegistry,
} from "@sytui/core";
import type { UICommonProps, UIElement, UIKey } from "@sytui/jsx";
import type { DialogController, ListController, TextInputController } from "@sytui/controllers";

import type { CatalogueComponent, UIPartStyles } from "../component-types.ts";
import { withResponsiveColumns } from "../responsive.ts";
import { renderCommandPalette } from "./palette-render.ts";
import { DEFAULT_COLUMNS } from "./shell-policy.ts";

/** Named styling hooks for the palette's query, result, and state cells. */
export type CommandPalettePartStyles = UIPartStyles<
  "root" | "query" | "list" | "group" | "item" | "shortcut" | "empty"
>;

export interface CommandPaletteItem {
  readonly id: UIKey;
  readonly label: string;
  readonly description?: string;
  /** Optional explicit group heading; ungrouped items keep the flat list path. */
  readonly group?: string;
  /** A compact shortcut shown in a trailing result cell. */
  readonly shortcut?: string;
  readonly keywords?: readonly string[];
  /** The inspectable keymap layer that owns this command. */
  readonly layer?: string;
  /** Display routes copied from the command inspection snapshot. */
  readonly keys?: readonly string[];
  /** Bounded conflict summaries copied from the command inspection snapshot. */
  readonly conflicts?: readonly string[];
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly commandId?: string;
}

/** The immutable command snapshot accepted by {@link CommandPalette}. */
export type CommandPaletteInspection = Pick<CommandKeymapInspection, "legend" | "truncated"> &
  Partial<Pick<CommandKeymapInspection, "layers" | "diagnostics">>;

export type CommandPaletteStatus = "ready" | "loading" | "error";

export interface CommandPaletteProps extends UICommonProps {
  /** Terminal width used to bound the modal palette at narrow sizes. */
  readonly columns?: number;
  /** Caller-owned entries remain visible when an inspection is supplied. */
  readonly items?: readonly CommandPaletteItem[];
  /** A snapshot from the same command registry that dispatches actions. */
  readonly inspection?: CommandPaletteInspection;
  /** Convenience source for a fresh snapshot; ignored when `inspection` is supplied. */
  readonly commandRegistry?: CommandRegistry;
  /** Optional context used once when deriving the registry snapshot. */
  readonly commandContext?: CommandContext;
  readonly label?: string;
  readonly description?: string;
  readonly open?: boolean;
  /** Opt into a transparent palette; the modal surface is opaque by default. */
  readonly transparent?: boolean;
  readonly query?: string;
  readonly placeholder?: string;
  readonly queryLabel?: string;
  readonly selectedId?: UIKey;
  readonly controller?: ListController;
  /** Optional modal lifecycle state for focus trapping and invoker restoration. */
  readonly dialogController?: DialogController;
  /** Node restored by a host after the modal palette closes. */
  readonly invokerId?: UIKey;
  readonly queryController?: TextInputController;
  readonly emptyLabel?: string;
  readonly loadingLabel?: string;
  readonly errorLabel?: string;
  readonly status?: CommandPaletteStatus;
  readonly maxResults?: number;
  /** Maximum rich result rows materialized around the active command. */
  readonly maxVisibleItems?: number;
  readonly closeCommandId?: string;
  readonly dismissible?: boolean;
  readonly partStyles?: CommandPalettePartStyles;
}

export {
  MAX_COMMAND_PALETTE_CONFLICTS,
  MAX_COMMAND_PALETTE_ITEMS,
  MAX_COMMAND_PALETTE_QUERY_LENGTH,
  MAX_COMMAND_PALETTE_QUERY_TOKENS,
  MAX_COMMAND_PALETTE_RESULTS,
  MAX_COMMAND_PALETTE_ROUTES,
} from "./palette-utils.ts";
export { commandPaletteItemsFromInspection } from "./palette-inspection.ts";
export { filterCommandPaletteItems } from "./palette-filter.ts";

/** A controlled palette with built-in bounded search and explicit async states. */
export const CommandPalette: CatalogueComponent<CommandPaletteProps> = (
  props: CommandPaletteProps,
): UIElement =>
  props.columns === undefined
    ? withResponsiveColumns(props, (resolvedProps) => CommandPalette(resolvedProps))
    : renderCommandPalette({ ...props, columns: props.columns ?? DEFAULT_COLUMNS });
