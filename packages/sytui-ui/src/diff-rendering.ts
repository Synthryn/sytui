import type { CatalogueComponent } from "./component-types.ts";
import {
  View as NativeView,
  type UIActionBinding,
  type UICommonProps,
  type UIElement,
} from "@sytui/jsx";
import { disableBindings, fraction, mergeInteraction, mergeLayout } from "./component-helpers.ts";
import { actionBindings, cleanProps, selectionNavigationBindings } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { boundedColumns } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";
import { boundedMaterialized, boundedText, MAX_DIFF_LABEL_LENGTH } from "./diff-validation.ts";
import type { DiffProps } from "./diff-model.ts";
import { MAX_DIFF_LINE_LENGTH } from "./diff-spans.ts";
import { normalizeRows, resolveDiffInput } from "./diff-parsing.ts";
import {
  countRows,
  diffSummary,
  materializeRows,
  resolveDisplayMode,
  widthMode,
} from "./diff-layout.ts";
import { renderDiffRows } from "./diff-render.ts";

/**
 * Render a bounded unified diff. The component accepts structured rows,
 * patches, or before/after text while keeping all parsing and materialization
 * work inside explicit limits.
 */
export const Diff: CatalogueComponent<DiffProps> = (props: DiffProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Diff(resolvedProps));
  }
  return renderDiff({ ...props, columns: boundedColumns(props.columns) });
};

interface PreparedDiff {
  readonly bindings: readonly UIActionBinding[];
  readonly children: UICommonProps["children"];
  readonly disabled: boolean;
  readonly emptyLabel: string;
  readonly label: string;
  readonly rowChildren: readonly UIElement[];
  readonly rest: Omit<UICommonProps, "children" | "bindings"> & Readonly<Record<string, unknown>>;
  readonly summary: string;
}

function renderDiff(props: DiffProps & { readonly columns: number }): UIElement {
  const model = prepareDiff(props);
  const content =
    model.rowChildren.length === 0
      ? [
          Text({
            text: model.emptyLabel,
            tone: "muted",
            semantics: { role: "status", name: model.label, value: model.emptyLabel },
          }),
        ]
      : model.rowChildren;
  return NativeView(
    cleanProps({
      ...model.rest,
      children: model.children === undefined ? content : [...content, model.children],
      label: model.label,
      bindings: model.bindings,
      style: mergeInteraction(
        mergeLayout(model.rest.style, {
          direction: "column",
          width: fraction(1),
          overflow: model.rest.style?.layout?.overflow ?? "scroll",
        }),
        { disabled: model.disabled, focusable: model.rest.style?.interaction?.focusable ?? true },
      ),
      semantics: {
        ...model.rest.semantics,
        role: "list",
        name: model.rest.semantics?.name ?? model.label,
        value: model.rest.semantics?.value ?? model.summary,
      },
    }),
  );
}

function prepareDiff(props: DiffProps & { readonly columns: number }): PreparedDiff {
  const {
    children,
    lines,
    source,
    patch,
    diff,
    before,
    after,
    old,
    new: updated,
    oldText,
    newText,
    oldLines,
    newLines,
    label: sourceLabel = "diff",
    columns,
    mode,
    sideBySide,
    view,
    maxLines,
    maxMaterialized,
    offsetRow = 0,
    showLineNumbers = true,
    selectable = true,
    focusCommandId = "diff.focus",
    copyCommandId = "diff.copy",
    hunkNavigation = true,
    previousHunkCommandId = "diff.previous-hunk",
    nextHunkCommandId = "diff.next-hunk",
    noColor = false,
    intraline = true,
    emptyLabel = "no changes",
    bindings: sourceBindings,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_DIFF_LABEL_LENGTH, "diff");
  const input = resolveDiffInput(
    lines,
    source ?? patch ?? diff,
    before ?? old ?? oldText ?? oldLines,
    after ?? updated ?? newText ?? newLines,
  );
  const logicalRows = normalizeRows(input, intraline);
  const limit = boundedMaterialized(maxLines ?? maxMaterialized);
  const visibleRows = materializeRows(logicalRows, limit, offsetRow);
  const width = widthMode(boundedColumns(columns));
  const counts = countRows(logicalRows);
  const displayMode = resolveDisplayMode(view, mode, sideBySide);
  const rowChildren = renderDiffRows(
    visibleRows,
    width,
    showLineNumbers,
    noColor,
    selectable,
    displayMode === "side-by-side",
    rest.id,
  );
  const summary = diffSummary(counts, logicalRows.length);
  const disabled =
    rest.style?.interaction?.disabled === true || rest.semantics?.state?.disabled === true;
  return {
    bindings: diffBindings(
      sourceBindings,
      disabled,
      label,
      focusCommandId,
      copyCommandId,
      hunkNavigation,
      previousHunkCommandId,
      nextHunkCommandId,
      logicalRows.some((row) => row.kind === "hunk"),
    ),
    children,
    disabled,
    emptyLabel: boundedText(emptyLabel, MAX_DIFF_LINE_LENGTH, "no changes"),
    label,
    rowChildren,
    rest,
    summary,
  };
}

function copyBinding(
  commandId: string,
  label: string,
  disabled: boolean,
): readonly UIActionBinding[] {
  return [
    Object.freeze({
      commandId,
      title: `copy ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Control+C"]) }]),
      pointerRoutes: Object.freeze([{ gesture: "context" as const, button: "secondary" as const }]),
    }),
  ];
}

function diffBindings(
  source: readonly UIActionBinding[] | undefined,
  disabled: boolean,
  label: string,
  focusCommandId: string,
  copyCommandId: string,
  hunkNavigation: boolean,
  previousHunkCommandId: string,
  nextHunkCommandId: string,
  hasHunks: boolean,
): readonly UIActionBinding[] {
  const defaults = [
    ...actionBindings(focusCommandId, `focus ${label}`, disabled, ["Enter"]),
    ...copyBinding(copyCommandId, label, disabled),
    ...selectionNavigationBindings(label, disabled),
    ...(hunkNavigation && hasHunks
      ? [
          ...actionBindings(previousHunkCommandId, `previous hunk ${label}`, disabled, ["["]),
          ...actionBindings(nextHunkCommandId, `next hunk ${label}`, disabled, ["]"]),
        ]
      : []),
  ];
  return mergeDiffBindings(disabled ? disableBindings(source) : source, defaults);
}

function mergeDiffBindings(
  source: readonly UIActionBinding[] | undefined,
  defaults: readonly UIActionBinding[],
): readonly UIActionBinding[] {
  const bindings = [...(source ?? [])];
  for (const binding of defaults) {
    if (!bindings.some((candidate) => candidate.commandId === binding.commandId)) {
      bindings.push(binding);
    }
  }
  return Object.freeze(bindings);
}
