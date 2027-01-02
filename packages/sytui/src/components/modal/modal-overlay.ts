import { omitUndefined } from "../../runtime/optional.ts";
import {
  createContext,
  createElement,
  useContext,
  useRef,
  type ReactElement,
  type Ref,
  type RefObject,
} from "react";
import { instanceOfHandle, type DirectHandle } from "../../react/index.ts";
import { useOverlayTriggerState } from "../shared/lazy-stately.ts";
import type { OverlayTriggerProps, OverlayTriggerState } from "react-stately";
import { getFocused } from "../../direct-focus.ts";
import type { LayoutEvent } from "../shared/events.ts";
import {
  swallowKey,
  useEntering,
  useExitPresence,
  type ExitAfter,
} from "../shared/overlay/use-presence.ts";
import { AutoFocusClaimContext } from "../shared/focus.ts";
import { tabStop, useFocusManagerRef, useFocusScope } from "../shared/focus-scope.ts";
import { useOverlay } from "../shared/overlay/use-overlay.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { Provider, createSlotContext, provide, useContextProps } from "../shared/slots.ts";
import { useEvent, useHandleRef, useMergedRefProp } from "../shared/utils.ts";
import {
  OverlayModalContext,
  OverlayTriggerStateContext,
} from "../popover/overlay-trigger-state.ts";
import { PopoverContext } from "../popover/popover.ts";
import { overlayReset } from "../shared/overlay/reset.ts";

export interface ModalOverlayRenderProps extends RenderValues {
  /** Reserved for enter animations; always false. */
  isEntering: boolean;
  /** The overlay has closed and stays mounted for its `exitDuration`. */
  isExiting: boolean;
}

export interface ModalOverlayProps
  extends RenderProps<ModalOverlayRenderProps>, OverlayTriggerProps {
  id?: string;
  /** A press on the backdrop closes the modal. Default false; Escape closes it either way. */
  isDismissable?: boolean;
  /** Escape no longer closes the modal. */
  isKeyboardDismissDisabled?: boolean;
  /** The id of the element that opened the modal: focus returns to it on close. A `DialogTrigger` provides it. */
  invokerId?: string;
  /**
   * The element that takes focus when the modal opens. A descendant with `autoFocus` wins over it;
   * without either, the first focusable element takes focus.
   */
  initialFocus?: RefObject<DirectHandle | null>;
  /** Milliseconds the overlay stays mounted after it closes, with `isExiting` true, so an exit animation can play. Default 0. */
  exitDuration?: number;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `ModalOverlay` and `Modal`: `DialogTrigger` provides `invokerId`. */
export const ModalContext = createSlotContext<ModalOverlayProps, DirectHandle>();

/** The overlay root is the viewport; it centres its content on both axes. */
const MODAL_OVERLAY_CLASS_NAME = "w-full h-full flex flex-col items-center justify-center";

/**
 * The surface of the `ModalOverlay` above, for the `Modal` (or `Sheet` panel) that fills it: null
 * outside an overlay. A press outside the surface is a press on the backdrop or the page below.
 */
export const ModalSurfaceContext = createContext<RefObject<DirectHandle | null> | null>(null);

/** True in the surface of a modal overlay that has closed and waits to be removed. */
export const ModalExitingContext = createContext(false);

/** Removes a modal overlay that waits for its panel's transition; the panel calls it. */
export const ModalFinishExitContext = createContext<() => void>(() => undefined);

const HOST_PROPS = ["layer", "invokerId"];

interface OverlayInnerProps extends ModalOverlayProps {
  state: OverlayTriggerState;
  isExiting: boolean;
  finishExit: () => void;
}

/** Whether `inner` is `outer` or inside it. */
function contains(outer: DirectHandle | null, inner: DirectHandle | null): boolean {
  const root = outer === null ? undefined : instanceOfHandle(outer);
  if (root === undefined) return false;
  for (
    let node = inner === null ? null : (instanceOfHandle(inner) ?? null);
    node !== null;
    node = node.parent
  ) {
    if (node === root) return true;
  }
  return false;
}

/** Whether an HTML element with `autoFocus` inside `root` has the focus: it makes no claim. */
function holdsAutoFocus(root: DirectHandle | null): boolean {
  const focused = getFocused(root);
  return (
    focused !== null &&
    instanceOfHandle(focused)?.props.autoFocus === true &&
    contains(root, focused)
  );
}

/** Whether `target` is inside a system-layer overlay (a toast), which the modal's outside presses leave alone. */
function inSystemLayer(target: DirectHandle | null): boolean {
  for (
    let node = target === null ? null : (instanceOfHandle(target) ?? null);
    node !== null;
    node = node.parent
  ) {
    if (node.kind === "overlay" && node.props.layer === "system") return true;
  }
  return false;
}

function ModalOverlayInner(props: OverlayInnerProps): ReactElement {
  const { state, isDismissable = false, isKeyboardDismissDisabled = false } = props;
  const root = useRef<DirectHandle | null>(null);
  const surface = useHandleRef();
  const focused = useRef(false);
  const { overlayProps } = useOverlay({
    ref: surface,
    onClose: () => state.close(),
    isDismissable,
    isKeyboardDismissDisabled,
    shouldCloseOnInteractOutside: (target) => !inSystemLayer(target),
    ownsModalScope: true,
    awaitsFocus: () => !focused.current && !props.isExiting,
  });
  const ref = useMergedRefProp<DirectHandle>(root, props);
  const manager = useFocusManagerRef(root);
  const scopeProps = useFocusScope(root, { restoreFocus: true });
  // The content only exists natively once the host placed it, so focus moves in on the first layout,
  // unless a child (`autoFocus`) already took it; then `initialFocus`, then the first control. A dialog with nothing to tab to takes it itself.
  const claim = useRef(false);
  const claimFocus = useEvent((): void => {
    claim.current = true;
  });
  const onLayoutChange = useEvent((_event: LayoutEvent): void => {
    if (focused.current || props.isExiting) return;
    focused.current = true;
    if (claim.current || holdsAutoFocus(root.current)) return;
    props.initialFocus?.current?.focus();
    if (contains(root.current, getFocused(root.current))) return;
    if (manager.focusFirst({ accept: tabStop }) === null) manager.focusFirst();
  });
  const values: ModalOverlayRenderProps = { isEntering: useEntering(), isExiting: props.isExiting };
  const { children, ...resolved } = useRenderProps({
    ...props,
    values,
    defaultClassName: MODAL_OVERLAY_CLASS_NAME,
  });
  return createElement(
    "overlay",
    toIntrinsicProps(
      {
        id: props.id,
        ...resolved,
        ...scopeProps,
        ...overlayProps,
        // A panel on its way out takes no more keys: Enter would press a button that has closed.
        ...(props.isExiting ? { onKeyDownCapture: swallowKey } : {}),
        onLayoutChange,
        layer: "modal",
        invokerId: props.invokerId,
        ref,
      },
      HOST_PROPS,
    ),
    // Passive: the host requires the backdrop to be non-focusable. Presses on it dismiss through `useOverlay`.
    createElement("div", { stacking: "backdrop", className: "absolute inset-0 bg-scrim" }),
    createElement(
      Provider,
      {
        values: [
          provide(OverlayTriggerStateContext, state),
          provide(OverlayModalContext, true),
          provide(ModalExitingContext, props.isExiting),
          provide(ModalFinishExitContext, props.finishExit),
          provide(ModalSurfaceContext, surface),
          provide(AutoFocusClaimContext, claimFocus),
          ...overlayReset(),
          provide(PopoverContext, null),
          provide(ModalContext, null),
        ],
      },
      children,
    ),
  );
}

/**
 * The full-viewport layer of a modal: a backdrop and the focus scope around a `Modal`. It sits
 * above the page, which becomes inert (no hits, no focus) while it is open; Escape, or a press
 * on the backdrop with `isDismissable`, closes it, and focus returns to the invoker. Controlled
 * by `isOpen`, or by the enclosing `DialogTrigger`.
 */
export function ModalOverlay(props: ModalOverlayProps): ReactElement | null {
  return useModalOverlay(props, undefined);
}

/**
 * A `ModalOverlay`'s element. `exit` replaces `exitDuration` for a surface of the library that
 * leaves by its own transition and reports the end through `ModalFinishExitContext`.
 */
export function useModalOverlay(
  props: ModalOverlayProps,
  exit: ExitAfter | undefined,
): ReactElement | null {
  const [merged, ref] = useContextProps(props, ModalContext);
  const contextState = useContext(OverlayTriggerStateContext);
  const localState = useOverlayTriggerState(merged);
  const own = merged.isOpen !== undefined || merged.defaultOpen !== undefined;
  const state = own || contextState === null ? localState : contextState;
  const { isPresent, isExiting, finishExit } = useExitPresence(
    state.isOpen,
    exit ?? merged.exitDuration ?? 0,
  );
  return isPresent
    ? createElement(
        ModalOverlayInner,
        omitUndefined({ ...merged, state, ref, isExiting, finishExit }),
      )
    : null;
}
