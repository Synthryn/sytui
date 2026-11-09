import * as React from "react";
import type { ReactElement, ReactNode } from "react";
import * as Native from "@sytui/ui";
import { createElement, type UIActionHandler, type UIChild, type UIElement } from "@sytui/jsx";
import {
  CATALOGUE_HOST,
  CATALOGUE_SLOT,
  type ReactCatalogueComponent,
  type ReactCatalogueProps,
} from "./catalogue.ts";

type ReplaceCellRenderer<Props> = Props extends unknown
  ? Omit<Props, "renderCell" | "columns" | "renderFilter" | "filterContent"> & {
      readonly columns: readonly DataGridColumnDefinition[];
      readonly renderCell?: DataGridCellRenderer;
      readonly renderFilter?: (context: Native.DataGridFilterRenderContext) => ReactNode;
      readonly filterContent?: ReactNode;
    }
  : never;
export type DataGridCellRenderer = (
  value: Native.DataGridCell,
  context: Native.DataGridCellContext,
) => ReactNode;
export type DataGridColumnDefinition = Omit<Native.DataGridColumnDefinition, "renderCell"> & {
  readonly renderCell?: DataGridCellRenderer;
};
export type DataGridProps = ReplaceCellRenderer<Native.DataGridProps>;
export type VirtualizedListProps<Item> = Omit<Native.VirtualizedListOptions<Item>, "renderItem"> & {
  readonly renderItem: (
    item: Item,
    context: Native.VirtualizedListRenderContext<Item>,
  ) => ReactNode;
};

export interface PreparedCatalogue {
  readonly element: UIElement;
  readonly placeholders: ReadonlyMap<UIElement, string>;
}
interface Discovery extends PreparedCatalogue {
  readonly slots: readonly ReactElement[];
}
export interface CataloguePreparation {
  commit(): void;
}

/** Native preparation runs only after React commits, never in a speculative render. */
function useCommittedCollection(
  name: "DataGrid" | "VirtualizedList",
  props: { readonly onAction?: UIActionHandler },
  discover: (capture: (node: ReactNode, identity: string) => UIChild) => UIElement,
): ReactElement {
  const [prepared, setPrepared] = React.useState<{
    readonly props: object;
    readonly discovery: Discovery;
  }>();
  const preparation = React.useMemo<CataloguePreparation>(() => {
    let committed = false;
    return {
      commit: () => {
        if (committed) return;
        committed = true;
        const slots: ReactElement[] = [];
        const placeholders = new Map<UIElement, string>();
        const captured = new Map<string, UIChild>();
        const capture = (node: ReactNode, identity: string): UIChild => {
          const cached = captured.get(identity);
          if (cached !== undefined) return cached;
          if (
            node === null ||
            node === undefined ||
            typeof node === "boolean" ||
            typeof node === "string" ||
            typeof node === "number" ||
            typeof node === "bigint"
          ) {
            const child = node ?? null;
            captured.set(identity, child);
            return child;
          }
          if (Array.isArray(node)) {
            const children = node.map((child: ReactNode, index) =>
              capture(child, `${identity}/${index}`),
            );
            captured.set(identity, children);
            return children;
          }
          const placeholder = createElement("fragment", {}, undefined, identity);
          placeholders.set(placeholder, identity);
          slots.push(
            React.createElement(CATALOGUE_SLOT, { key: identity, slotName: identity }, node),
          );
          captured.set(identity, placeholder);
          return placeholder;
        };
        const element = discover(capture);
        setPrepared({ props, discovery: { element, placeholders, slots } });
      },
    };
  }, [props]);
  React.useLayoutEffect(() => preparation.commit(), [preparation]);
  const discovery = prepared?.props === props ? prepared.discovery : undefined;
  return React.createElement(
    CATALOGUE_HOST,
    {
      componentName: name,
      componentProps: {},
      references: discovery === undefined ? { preparation } : { prepared: discovery },
      onAction: props.onAction,
    },
    // Preserve the previous slot fibers while discovering the next bounded window.
    ...(prepared?.discovery.slots ?? []),
  );
}

export const DataGrid: ReactCatalogueComponent<DataGridProps> = (props) =>
  useCommittedCollection("DataGrid", props, (capture) => {
    const {
      children,
      onAction: _onAction,
      renderCell,
      renderFilter,
      filterContent,
      columns,
      ...rest
    } = props;
    const renderer =
      (render: DataGridCellRenderer): Native.DataGridCellRenderer =>
      (value, context) =>
        capture(
          render(value, context),
          JSON.stringify([
            context.rowKey === undefined ? "index" : "key",
            String(context.rowKey ?? context.rowIndex),
            context.column.id,
          ]),
        );
    return Native.DataGrid({
      ...rest,
      columns: columns.map((column) => {
        const { renderCell: render, ...definition } = column;
        return { ...definition, ...(render === undefined ? {} : { renderCell: renderer(render) }) };
      }),
      ...(renderCell === undefined ? {} : { renderCell: renderer(renderCell) }),
      ...(renderFilter === undefined
        ? {}
        : {
            renderFilter: (context: Native.DataGridFilterRenderContext) =>
              capture(renderFilter(context), "filter"),
          }),
      ...(filterContent === undefined
        ? {}
        : { filterContent: capture(filterContent, "filter-content") }),
      ...(children === undefined ? {} : { children: capture(children, "children") }),
    });
  });

export function VirtualizedList<
  Item,
  Input extends ReactCatalogueProps<VirtualizedListProps<Item>> = ReactCatalogueProps<
    VirtualizedListProps<Item>
  >,
>(
  props: ReactCatalogueProps<VirtualizedListProps<Item>> &
    Input & {
      readonly [Name in Exclude<
        keyof Input,
        keyof ReactCatalogueProps<VirtualizedListProps<Item>>
      >]: never;
    },
): ReactElement {
  return useCommittedCollection("VirtualizedList", props, (capture) => {
    const { children, onAction: _onAction, renderItem, ...rest } = props;
    return Native.VirtualizedList<Item>({
      ...rest,
      renderItem: (item, context) =>
        capture(renderItem(item, context), `row/${JSON.stringify(context.row.key)}`),
      ...(children === undefined ? {} : { children: capture(children, "children") }),
    });
  });
}
