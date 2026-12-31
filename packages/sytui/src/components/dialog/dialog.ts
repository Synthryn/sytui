import { GroupContext } from "../group/group.ts";
import * as React from "react";
import {
  Children,
  createElement,
  Fragment,
  isValidElement,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import type { DirectHandle } from "../../react/index.ts";
import { ButtonContext } from "../button/button.ts";
import { DialogFooter, DialogHeader } from "../card/card.ts";
import { HeadingContext } from "../heading/heading.ts";
import {
  OverlayModalContext,
  OverlayTriggerStateContext,
} from "../popover/overlay-trigger-state.ts";
import { hasTabStop } from "../shared/focus-scope.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import {
  DEFAULT_SLOT,
  Provider,
  createSlotContext,
  provide,
  useContextProps,
} from "../shared/slots.ts";
import { useMergedRefs } from "../shared/utils.ts";

export interface DialogRenderProps extends RenderValues {
  /** Closes the overlay the dialog is in. */
  close: () => void;
}

export interface DialogProps extends RenderProps<DialogRenderProps> {
  id?: string;
  /**
   * `"alertdialog"` is for a dialog that interrupts and needs an answer; it publishes as `alertdialog`.
   */
  role?: "dialog" | "alertdialog";
  /** Names the dialog; without it, a `Heading slot="title"` inside names it. */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `Dialog`: a trigger can supply its props. */
export const DialogContext = createSlotContext<DialogProps, DirectHandle>();

const DIALOG_CLASS_NAME = "flex flex-col gap-[16px] px-[24px] py-[16px] min-h-0";
/**
 * Between a `DialogHeader` and a `DialogFooter` the rest scrolls and they stay. The margin and
 * padding keep a focus ring at the edge from being cut off.
 */
const DIALOG_BODY_CLASS_NAME =
  "flex flex-col gap-[16px] min-h-0 overflow-y-auto -mx-[8px] px-[8px]";

const isPart = (node: ReactNode, part: typeof DialogHeader): boolean =>
  isValidElement(node) && node.type === part;

/**
 * The children as they are laid out: when the first is a `DialogHeader` or the last a
 * `DialogFooter`, what lies between scrolls in a box of its own, else the dialog scrolls.
 */
function scrollingContent(children: ReactNode): { content: ReactNode; scrolls: boolean } {
  const single = isValidElement<{ children?: ReactNode }>(children) && children.type === Fragment;
  const all = Children.toArray(single ? children.props.children : children);
  const top = isPart(all[0], DialogHeader) ? 1 : 0;
  const bottom = all.length > top && isPart(all.at(-1), DialogFooter) ? all.length - 1 : all.length;
  if (top === 0 && bottom === all.length) return { content: children, scrolls: true };
  const body = createElement(
    "div",
    { key: "body", className: DIALOG_BODY_CLASS_NAME },
    ...all.slice(top, bottom),
  );
  return { content: [...all.slice(0, top), body, ...all.slice(bottom)], scrolls: false };
}

/**
 * The content of a modal or popover: a `dialog` named by its `Heading slot="title"` (or
 * `aria-label`). A `Button slot="close"` inside closes the overlay; children can be a function of
 * `{ close }`. It takes focus when nothing inside it can.
 */
export function Dialog(props: DialogProps): ReactElement {
  const [merged, ref] = useContextProps(props, DialogContext);
  const state = useContext(OverlayTriggerStateContext);
  const modal = useContext(OverlayModalContext);
  const titleId = useId();
  const close = useMemo(() => () => state?.close(), [state]);
  const root = useRef<DirectHandle | null>(null);
  const mergedRef = useMergedRefs<DirectHandle>(root, ref);
  // A dialog with nothing to tab to takes focus itself, so Escape and the focus scope have a place to land.
  const [bare, setBare] = useState(false);
  // Runs after every commit on purpose: children can gain or lose their tab stops at any time.
  const syncBare = React.useEffectEvent(() => setBare(!hasTabStop(root.current)));
  useLayoutEffect(() => syncBare());
  const named = merged["aria-label"] !== undefined || merged["aria-labelledby"] !== undefined;
  const values: DialogRenderProps = { close };
  const { content, scrolls } = scrollingContent(
    typeof merged.children === "function"
      ? merged.children({ ...values, defaultChildren: undefined })
      : merged.children,
  );
  const { children, ...resolved } = useRenderProps({
    ...merged,
    children: content,
    values,
    defaultClassName: scrolls ? `${DIALOG_CLASS_NAME} overflow-y-auto` : DIALOG_CLASS_NAME,
  });
  return createElement(
    "div",
    toIntrinsicProps({
      id: merged.id,
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-labelledby"] ?? (named ? undefined : titleId),
      "aria-describedby": merged["aria-describedby"],
      "aria-modal": modal ? true : undefined,
      ...resolved,
      ...(bare ? { focusable: true, excludeFromTabOrder: true } : {}),
      role: merged.role ?? "dialog",
      ref: mergedRef,
    }),
    createElement(
      Provider,
      {
        values: [
          // An outer field's group props stop here: a Group in a picker's popover would take its id.
          provide(GroupContext, null),
          provide(HeadingContext, {
            slots: { [DEFAULT_SLOT]: {}, title: { id: titleId, level: 2 } },
          }),
          provide(ButtonContext, {
            slots: {
              [DEFAULT_SLOT]: {},
              close: { variant: "secondary", onPress: close },
            },
          }),
        ],
      },
      children,
    ),
  );
}
