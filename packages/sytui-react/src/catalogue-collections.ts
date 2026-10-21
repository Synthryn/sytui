import * as React from "react";
import type { ReactElement, ReactNode } from "react";
import type * as Native from "@sytui/ui";
import type { UIActionContext, UIActionHandler, UIKey } from "@sytui/jsx";
import {
  bind,
  CATALOGUE_HOST,
  CATALOGUE_SLOT,
  type CatalogueBindingName,
  type ReactCatalogueComponent,
  type ReactCatalogueProps,
} from "./catalogue.ts";

export type CollectionSelectionHandler = (
  id: UIKey,
  context: UIActionContext,
) => void | Promise<void>;
type SelectionProps = { readonly onSelect?: CollectionSelectionHandler };
export type ListProps = Native.ListProps & SelectionProps;
export type RadioGroupProps = Native.RadioGroupProps & SelectionProps;
export type SegmentedControlProps = Native.SegmentedControlProps & SelectionProps;
export type MenuItem = Omit<Native.MenuItem, "content" | "items" | "children" | "submenu"> & {
  readonly content?: ReactNode;
  readonly items?: readonly MenuItem[];
  readonly children?: readonly MenuItem[];
  readonly submenu?: readonly MenuItem[];
};
export type SelectItem = Omit<Native.SelectItem, "content" | "items"> & {
  readonly content?: ReactNode;
  readonly items?: readonly SelectItem[];
};
export type TreeItem = Omit<Native.TreeItem, "icon" | "children"> & {
  readonly icon?: ReactNode;
  readonly children?: readonly TreeItem[];
};
export type TabItem = Omit<Native.TabItem, "panel"> & { readonly panel?: ReactNode };
export type AccordionItem = Omit<Native.AccordionItem, "content"> & { readonly content: ReactNode };
export type TableRichCell = Omit<Native.TableRichCell, "content"> & {
  readonly content?: ReactNode;
};
export type TableCell = ReactNode | TableRichCell;
export type TableRow = Omit<Native.TableRow, "cells"> & { readonly cells: readonly TableCell[] };
export type MenuProps = Omit<Native.MenuProps, "items"> &
  SelectionProps & { readonly items: readonly MenuItem[] };
export type ComboboxProps = Omit<Native.ComboboxProps, "items"> &
  SelectionProps & { readonly items: readonly MenuItem[] };
export type ContextMenuProps = Omit<Native.ContextMenuProps, "items"> &
  SelectionProps & { readonly items: readonly MenuItem[] };
export type SelectProps = Omit<Native.SelectProps, "items"> &
  SelectionProps & { readonly items: readonly SelectItem[] };
export type TreeProps = Omit<Native.TreeProps, "items"> &
  SelectionProps & { readonly items: readonly TreeItem[] };
export type TabsProps = Omit<Native.TabsProps, "items"> &
  SelectionProps & { readonly items: readonly TabItem[] };
export type AccordionProps = Omit<Native.AccordionProps, "items"> &
  SelectionProps & { readonly items: readonly AccordionItem[] };
export type TableProps = Omit<Native.TableProps, "rows"> &
  SelectionProps & { readonly rows: readonly TableRow[] };
export type CommandPaletteProps = Native.CommandPaletteProps & SelectionProps;

type SlotPath = readonly (string | number)[];

/** Descriptor content stays in React; only its committed native children cross the seam. */
function collection<Props extends object>(
  name: CatalogueBindingName,
  contentFields: readonly string[] = [],
  references: readonly string[] = [],
): ReactCatalogueComponent<Props> {
  return (props: ReactCatalogueProps<Props>): ReactElement => {
    const { children, onAction, key: _key, ...rest } = props;
    const slots: ReactElement[] = [];
    const actions = new Map<
      string,
      { readonly id: UIKey; readonly commandId: string | undefined }
    >();
    const prefix = React.useId();
    const identities = React.useRef(new Map<string, string>());
    const serial = React.useRef(0);
    const retained = new Map<string, string>();
    const source: Readonly<Record<string, unknown>> = rest;
    const onSelect = source.onSelect as CollectionSelectionHandler | undefined;
    const palette =
      name === "CommandPalette" ? (props as ReactCatalogueProps<CommandPaletteProps>) : undefined;
    const capture = (value: unknown, path: SlotPath, identity: string): unknown => {
      if (Array.isArray(value)) {
        return value.map((entry: unknown, index) =>
          capture(entry, [...path, index], `${identity}/${index}`),
        );
      }
      if (typeof value !== "object" || value === null) return value;
      if (React.isValidElement(value)) return slot(value, path, identity);
      const record = value as Readonly<Record<string, unknown>>;
      const id = record.id;
      const itemIdentity =
        typeof id === "string" || typeof id === "number" || typeof id === "bigint"
          ? `${identity.slice(0, identity.lastIndexOf("/"))}/${String(id)}`
          : identity;
      const result: Record<string, unknown> = {};
      for (const [field, entry] of Object.entries(record)) {
        if (entry === undefined) continue;
        result[field] = contentFields.includes(field)
          ? slot(entry as ReactNode, [...path, field], `${itemIdentity}/${field}`)
          : capture(entry, [...path, field], `${itemIdentity}/${field}`);
      }
      if (
        onSelect !== undefined &&
        (typeof id === "string" || typeof id === "number" || typeof id === "bigint")
      ) {
        const command =
          identities.current.get(itemIdentity) ??
          `react.select.${prefix}.${String(serial.current++)}`;
        retained.set(itemIdentity, command);
        actions.set(command, {
          id,
          commandId: typeof record.commandId === "string" ? record.commandId : undefined,
        });
        result.commandId = command;
      }
      return result;
    };
    const slot = (content: ReactNode, path: SlotPath, identity: string): null => {
      slots.push(
        React.createElement(
          CATALOGUE_SLOT,
          {
            key: identity,
            slotName: identity,
            slotPath: path,
          },
          content,
        ),
      );
      return null;
    };
    const componentProps: Record<string, unknown> = {};
    const refs: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(source)) {
      if (field === "onSelect" || field === "controller") continue;
      if (references.includes(field)) refs[field] = value;
      else
        componentProps[field] =
          field === "items" || field === "rows" ? capture(value, [field], field) : value;
    }
    if ((name === "Table" || name === "Tabs") && componentProps.id === undefined) {
      componentProps.id = prefix;
    }
    identities.current = retained;
    const action: UIActionHandler | undefined =
      onSelect === undefined
        ? onAction
        : async (context) => {
            const item = actions.get(context.commandId);
            const authoredContext =
              item?.commandId === undefined ? context : { ...context, commandId: item.commandId };
            const id =
              item?.id ??
              (palette !== undefined &&
              (palette.inspection !== undefined
                ? palette.inspection.legend.some((entry) => entry.commandId === context.commandId)
                : palette.commandRegistry?.get(context.commandId) !== undefined)
                ? context.commandId
                : undefined);
            if (id !== undefined) await onSelect(id, authoredContext);
            await onAction?.(authoredContext);
          };
    return React.createElement(
      CATALOGUE_HOST,
      {
        componentName: name,
        componentProps,
        references: refs,
        controller: source.controller,
        onAction: action,
      },
      children,
      ...slots,
    );
  };
}

export const List = collection<ListProps>("List");
export const Menu = collection<MenuProps>("Menu", ["content"]);
export const Select = collection<SelectProps>("Select", ["content"]);
export const Combobox = collection<ComboboxProps>("Combobox", ["content"], ["queryController"]);
export const ContextMenu = collection<ContextMenuProps>("ContextMenu", ["content"]);
export const Tabs = collection<TabsProps>("Tabs", ["panel"]);
export const Tree = collection<TreeProps>("Tree", ["icon"]);
export const Accordion = collection<AccordionProps>("Accordion", ["content"]);
export const Table = collection<TableProps>("Table", ["content"]);
export const RadioGroup = collection<RadioGroupProps>("RadioGroup");
export const SegmentedControl = collection<SegmentedControlProps>("SegmentedControl");
export const CommandPalette = collection<CommandPaletteProps>(
  "CommandPalette",
  [],
  ["inspection", "commandRegistry", "commandContext", "dialogController", "queryController"],
);
export const Keymap = bind<Native.KeymapProps>(
  "Keymap",
  [],
  ["inspection", "commandRegistry", "commandContext", "queryController"],
);
export const WhichKey = bind<Native.WhichKeyProps>("WhichKey", [], ["inspection"]);
export const Pagination = bind<Native.PaginationProps>("Pagination");
export const DataGridColumnHeader = bind<Native.DataGridColumnHeaderProps>(
  "DataGridColumnHeader",
  [],
  ["column"],
);
