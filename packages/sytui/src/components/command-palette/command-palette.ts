import { watchHandlerProps } from "../../handler-errors.ts";
import { createElement, useMemo, useState, type ReactElement, type ReactNode } from "react";
import type { Key } from "react-stately";
import { Autocomplete } from "../autocomplete/index.ts";
import { Dialog } from "../dialog/index.ts";
import { Header } from "../shared/collections/index.ts";
import { ListBox, ListBoxItem, ListBoxSection } from "../list-box/index.ts";
import { FramedListContext } from "../shared/spacing.ts";
import { Modal, ModalOverlay, type ModalOverlayProps } from "../modal/index.ts";
import type { KeyboardEvent } from "../shared/events.ts";
import { Input, TextField } from "../text-field/index.ts";
import {
  COMMAND_PALETTE_CLASSES,
  COMMAND_PALETTE_DEFAULTS,
  type CommandPaletteClasses,
  paletteString,
} from "./command-palette-defaults.ts";
import { useLocale } from "../shared/i18n.ts";
import { cn } from "../../jsx/class-names.ts";
import {
  useGroups,
  useLoaded,
  type CommandPaletteItem,
  type CommandPaletteSource,
  type Group,
  type Result,
} from "./command-palette-source.ts";
import { useAscii } from "../../react/root-context.ts";
import { asciiText } from "../shared/ascii.ts";
import { createParent } from "../shared/create-parent.ts";

export interface CommandPaletteProps extends Pick<
  ModalOverlayProps,
  "isOpen" | "defaultOpen" | "onOpenChange"
> {
  /** Where the results come from, in group order. */
  sources: readonly CommandPaletteSource[];
  /** Runs with the item chosen by Enter or a press. */
  onAction?: (item: CommandPaletteItem, source: CommandPaletteSource) => void;
  /** Default `COMMAND_PALETTE_DEFAULTS.closeOnAction`. */
  closeOnAction?: boolean;
  /** Default `COMMAND_PALETTE_DEFAULTS.isDismissable`. */
  isDismissable?: boolean;
  /** The pointer moves the focused result, so Enter runs the hovered one. Default false. */
  shouldFocusOnHover?: boolean;
  /** Default `COMMAND_PALETTE_DEFAULTS.placeholder`. */
  placeholder?: string;
  /** Default `COMMAND_PALETTE_DEFAULTS.title`. */
  title?: string;
  /** Default `COMMAND_PALETTE_DEFAULTS.maxResults`. */
  maxResults?: number;
  /** Default `COMMAND_PALETTE_DEFAULTS.emptyLabel`. */
  emptyLabel?: string;
  /** Default `COMMAND_PALETTE_DEFAULTS.loadingLabel`. */
  loadingLabel?: string;
  /** Default `COMMAND_PALETTE_DEFAULTS.failedLabel`. */
  failedLabel?: (source: string) => string;
  /** Default `COMMAND_PALETTE_DEFAULTS.hints`. */
  hints?: string;
  /** Replaces the classes of the named elements. */
  classes?: Partial<CommandPaletteClasses>;
}

function labelNodes(text: string, positions: readonly number[], matchClass: string): ReactNode[] {
  const hits = new Set(positions);
  const nodes: ReactNode[] = [];
  let run = "";
  let marked = false;
  const flush = (): void => {
    if (run === "") return;
    nodes.push(
      createElement(
        "span",
        { key: nodes.length, ...(marked ? { className: matchClass } : {}) },
        run,
      ),
    );
    run = "";
  };
  for (let at = 0; at < text.length; at += 1) {
    const isHit = hits.has(at);
    if (isHit !== marked) {
      flush();
      marked = isHit;
    }
    run += text.charAt(at);
  }
  flush();
  return nodes;
}

/** The description and the owner take the highlighted row's own text colour, which is readable on its fill. */
function rowContent(
  result: Result,
  classes: CommandPaletteClasses,
  highlighted: boolean,
): ReactNode[] {
  const { item } = result;
  const secondary = (className: string): string =>
    highlighted ? cn(className, "text-focus-foreground") : className;
  return [
    createElement(
      "div",
      { key: "label", className: classes.label },
      ...labelNodes(item.label, result.positions, classes.match),
    ),
    item.description === undefined
      ? null
      : createElement(
          "span",
          { key: "description", className: secondary(classes.description) },
          item.description,
        ),
    item.owner === undefined
      ? null
      : createElement("span", { key: "owner", className: secondary(classes.owner) }, item.owner),
    item.shortcut === undefined
      ? null
      : createElement("span", { key: "shortcut", className: classes.shortcut }, item.shortcut),
  ];
}

function row(result: Result, classes: CommandPaletteClasses): ReactElement {
  const { item } = result;
  return createElement(ListBoxItem, {
    key: result.key,
    id: result.key,
    textValue: item.label,
    "aria-label": item.label,
    className: classes.item,
    ...(item.isDisabled === true ? { isDisabled: true } : {}),
    children: ({ isFocusVisible }) => rowContent(result, classes, isFocusVisible),
  });
}

interface BodyProps extends CommandPaletteProps {
  close: () => void;
}

function renderGroups(groups: readonly Group[], classes: CommandPaletteClasses): ReactNode[] {
  return groups.map((group) =>
    group.title === ""
      ? group.results.map((result) => row(result, classes))
      : createParent(ListBoxSection, { key: group.title, id: group.title }, [
          createElement(Header, { className: classes.header }, group.title),
          ...group.results.map((result) => row(result, classes)),
        ]),
  );
}

function PaletteBody(props: BodyProps): ReactElement {
  const {
    sources,
    onAction,
    close,
    closeOnAction = COMMAND_PALETTE_DEFAULTS.closeOnAction,
    maxResults = COMMAND_PALETTE_DEFAULTS.maxResults,
    failedLabel = COMMAND_PALETTE_DEFAULTS.failedLabel,
  } = props;
  const { locale } = useLocale();
  const ascii = useAscii();
  // The library's own strings only: the application's are drawn as written.
  const own = (text: string): string => (ascii ? asciiText(text) : text);
  const {
    placeholder = paletteString(locale, "placeholder"),
    title = paletteString(locale, "title"),
    emptyLabel = paletteString(locale, "empty"),
    loadingLabel = own(paletteString(locale, "loading")),
    hints = own(paletteString(locale, "hints")),
  } = props;
  const classes = { ...COMMAND_PALETTE_CLASSES, ...props.classes };
  const [query, setQuery] = useState("");
  const loaded = useLoaded(sources, query);
  const groups = useGroups(sources, loaded, query, maxResults);
  const byKey = useMemo(
    () => new Map(groups.flatMap((group) => group.results.map((result) => [result.key, result]))),
    [groups],
  );
  const run = (result: Result | undefined): void => {
    if (result === undefined || result.item.isDisabled === true) return;
    onAction?.(result.item, result.source);
    if (closeOnAction) close();
  };
  // Autocomplete runs the focused item itself; Enter after Home or an arrow key dropped the focus runs the best match.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" || event.modifiers.length > 0 || event.defaultPrevented) return;
    event.preventDefault();
    run(groups[0]?.results.find((result) => result.item.isDisabled !== true));
  };
  const loading = sources.some((source) => loaded.get(source.id)?.state === "loading");
  const failed = sources.filter((source) => loaded.get(source.id)?.state === "failed");
  const status = [
    ...(loading ? [loadingLabel] : []),
    ...failed.map((source) => failedLabel(source.title ?? source.id, locale)),
  ];
  return createElement(
    "div",
    { className: classes.dialog, onKeyDown },
    createElement(
      Autocomplete,
      { filter: null, inputValue: query, onInputChange: setQuery, autoFocusFirst: true },
      createElement(
        TextField,
        { "aria-label": title, autoFocus: true },
        createElement(Input, { placeholder, className: classes.input }),
      ),
      // The palette spaces its own parts.
      createElement(
        FramedListContext.Provider,
        { value: true },
        createParent(
          ListBox,
          {
            "aria-label": title,
            className: classes.list,
            onAction: (key: Key) => run(byKey.get(String(key))),
            shouldFocusOnHover: props.shouldFocusOnHover === true,
            renderEmptyState: () =>
              loading ? null : createElement("div", { className: classes.empty }, emptyLabel),
          },
          renderGroups(groups, classes),
        ),
      ),
    ),
    status.length === 0
      ? null
      : createElement("span", { className: classes.status }, status.join("  ")),
    hints === "" ? null : createElement("span", { className: classes.hints }, hints),
  );
}

/**
 * A modal search over commands, files, sessions or anything else you can list. Typing fuzzy-ranks
 * the static items of each source and asks each function source again; results are grouped by
 * title with the matched letters marked, a shortcut chip and an owner label. ArrowDown and
 * ArrowUp move through the results while focus stays in the input, the first result is focused on
 * open and after each change of the query, Enter runs the focused result and a press runs the one pressed. Escape,
 * or a press on the backdrop, closes the palette and returns focus to where it was.
 */
export function CommandPalette(given: CommandPaletteProps): ReactElement {
  const props = watchHandlerProps(given);
  const { locale } = useLocale();
  const classes = { ...COMMAND_PALETTE_CLASSES, ...props.classes };
  const { isOpen, defaultOpen, onOpenChange } = props;
  return createElement(
    ModalOverlay,
    {
      ...(isOpen === undefined ? {} : { isOpen }),
      ...(defaultOpen === undefined ? {} : { defaultOpen }),
      ...(onOpenChange === undefined ? {} : { onOpenChange }),
      isDismissable: props.isDismissable ?? COMMAND_PALETTE_DEFAULTS.isDismissable,
      // A fixed distance from the top: centred, the input would move with the number of results.
      className: "justify-start pt-8",
    },
    createElement(
      Modal,
      { className: classes.modal },
      createElement(Dialog, {
        "aria-label": props.title ?? paletteString(locale, "title"),
        // The palette pads its own parts: the dialog's padding on top would double it.
        className: () => "flex flex-col",
        children: ({ close }) => createElement(PaletteBody, { ...props, close }),
      }),
    ),
  );
}
