import { watchHandlerProps } from "../../handler-errors.ts";
import { createElement, type ReactElement, type ReactNode, type Ref } from "react";
import { useControlledState } from "react-stately/useControlledState";
import type { DirectHandle } from "../../react/index.ts";
import { cn } from "../../jsx/class-names.ts";
import { useAscii, useNoColor } from "../../react/root-context.ts";
import { Icon } from "../icon/icon.ts";
import { Link } from "../link/link.ts";
import {
  CENTRED,
  FILLED_ROW_FOCUS,
  focusRing,
  isFilledRow,
  useControl,
  type TextSize,
} from "../shared/control.ts";
import { bracketed } from "../shared/brackets.ts";
import { LOST_HOVER, useLostFills } from "../shared/lost-fills.ts";
import { useLocale } from "../shared/i18n.ts";
import {
  forwardedAttributes,
  toIntrinsicProps,
  useRenderProps,
  type ClassNameProp,
  type RenderValues,
  type StyleProp,
} from "../shared/props-render.ts";
import { defineStrings } from "../shared/strings.ts";
import { useRefProp } from "../shared/utils.ts";
import { pageItems } from "./page-items.ts";

export interface PaginationRenderProps extends RenderValues {
  isDisabled: boolean;
}

export interface PaginationProps {
  id?: string;
  pageCount: number;
  /** The current page, counted from 1. */
  page?: number;
  defaultPage?: number;
  onPageChange?: (page: number) => void;
  /** Pages shown on each side of the current one. Default 1. */
  siblingCount?: number;
  isDisabled?: boolean;
  /** The height and side padding of the links. */
  size?: TextSize;
  className?: ClassNameProp<PaginationRenderProps>;
  style?: StyleProp<PaginationRenderProps>;
  /** Default "Pagination", in the locale's language. */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  ref?: Ref<DirectHandle>;
}

const PAGINATION_CLASS_NAME = "flex flex-row flex-wrap items-center gap-1";

const paginationString = defineStrings("pagination", {
  en: { label: "Pagination", previous: "Previous", next: "Next", page: "Page" },
  de: { label: "Seitennummerierung", previous: "Zurück", next: "Weiter", page: "Seite" },
  ja: { label: "ページ送り", previous: "前へ", next: "次へ", page: "ページ" },
  he: { label: "עימוד", previous: "הקודם", next: "הבא", page: "עמוד" },
});

const LINK_CLASS_NAME = `${CENTRED} w-fit min-w-[5ch] text-foreground data-[hovered]:bg-hover data-[pressed]:bg-secondary data-[pressed]:text-secondary-foreground data-[current]:bg-primary data-[current]:text-primary-foreground data-[current]:data-[hovered]:bg-primary/80 data-[current]:data-[pressed]:bg-primary/90 data-[current]:data-[pressed]:text-primary-foreground forced-colors:data-[current]:underline data-[disabled]:text-muted-foreground data-[current]:data-[disabled]:bg-muted data-[current]:data-[disabled]:text-muted-foreground`;

/** In 16 colours the muted fill is the page's own black: the disabled current page takes the border's grey. */
const LOST_CURRENT =
  "data-[current]:data-[disabled]:bg-border data-[current]:data-[disabled]:text-white";

/**
 * Previous, page and next links, as a `navigation` region; the current page's link carries
 * `aria-current="page"`. Each link is a Tab stop that Enter or a click presses.
 */
export function Pagination(given: PaginationProps): ReactElement {
  const props = watchHandlerProps(given);
  const { pageCount } = props;
  const isDisabled = props.isDisabled === true;
  const [wanted, setPage] = useControlledState(
    props.page,
    props.defaultPage ?? 1,
    props.onPageChange,
  );
  const page = Math.max(Math.min(wanted, pageCount), 1);
  const { direction, locale } = useLocale();
  const control = useControl(props.size);
  const refProp = useRefProp(props);
  const noColor = useNoColor();
  const lost = useLostFills();
  // Brackets need a positioned link; without colour they stand round the current page only.
  const linkClassName = cn(LINK_CLASS_NAME, "relative", control.box, lost && LOST_CURRENT);
  const ascii = useAscii();
  const link = (options: {
    key: string;
    target: number;
    label: ReactNode;
    name?: string;
    isCurrent?: boolean;
    padding: string;
  }): ReactElement =>
    createElement(Link, {
      key: options.key,
      className: () => {
        const filled = isFilledRow(control, options.isCurrent === true);
        return `${linkClassName} ${filled ? FILLED_ROW_FOCUS : focusRing(control)} ${options.padding}${lost && options.isCurrent !== true ? ` ${LOST_HOVER}` : ""}`;
      },
      isDisabled: isDisabled || options.target < 1 || options.target > pageCount,
      onPress: () => setPage(options.target),
      children: ({ isFocusVisible }) =>
        isFilledRow(control, options.isCurrent === true) && (isFocusVisible || noColor)
          ? bracketed(options.label, true)
          : options.label,
      ...(options.name === undefined ? {} : { "aria-label": options.name }),
      ...(options.isCurrent ? { "aria-current": "page" } : {}),
    });
  const rtl = direction === "rtl";
  const back = createElement(Icon, { key: "mark", name: rtl ? "chevron-right" : "chevron-left" });
  const on = createElement(Icon, { key: "mark", name: rtl ? "chevron-left" : "chevron-right" });
  const arrow = `${control.padding} gap-1`;
  const pages = pageItems(page, pageCount, props.siblingCount ?? 1).map((item) =>
    typeof item === "number"
      ? link({
          key: String(item),
          target: item,
          label: String(item),
          name: `${paginationString(locale, "page")} ${item}`,
          isCurrent: item === page,
          padding: "px-0",
        })
      : createElement(
          "span",
          { key: item, "aria-hidden": "true", className: "px-1 text-muted-foreground" },
          ascii ? "..." : "…",
        ),
  );
  const resolved = useRenderProps({
    ...forwardedAttributes(props),
    className: props.className,
    style: props.style,
    values: { isDisabled },
    defaultClassName: PAGINATION_CLASS_NAME,
  });
  const { children: _children, ...rest } = resolved;
  return createElement(
    "div",
    toIntrinsicProps({
      id: props.id,
      "aria-label":
        props["aria-label"] ??
        (props["aria-labelledby"] === undefined ? paginationString(locale, "label") : undefined),
      "aria-labelledby": props["aria-labelledby"],
      "aria-describedby": props["aria-describedby"],
      ...rest,
      role: "navigation",
      ...refProp,
    }),
    link({
      key: "previous",
      target: page - 1,
      label: [back, paginationString(locale, "previous")],
      name: paginationString(locale, "previous"),
      padding: arrow,
    }),
    ...pages,
    link({
      key: "next",
      target: page + 1,
      label: [paginationString(locale, "next"), on],
      name: paginationString(locale, "next"),
      padding: arrow,
    }),
  );
}
