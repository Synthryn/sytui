import { watchHandlerProps } from "../../handler-errors.ts";
import { omitUndefined } from "../../runtime/optional.ts";
import {
  createContext,
  createElement,
  useContext,
  useId,
  type ReactElement,
  type Ref,
} from "react";
import { useDisclosureState } from "../shared/lazy-stately.ts";
import type { Key } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import { ButtonContext } from "../button/button.ts";
import { content } from "../shared/list-collection.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { DEFAULT_SLOT, provide, Provider } from "../shared/slots.ts";
import { DisclosureGroupStateContext } from "./disclosure-group.ts";
import { useRefProp } from "../shared/utils.ts";

export interface DisclosureRenderProps extends RenderValues {
  isExpanded: boolean;
  isDisabled: boolean;
  /** `"expanded"` or `"collapsed"`. */
  state: "expanded" | "collapsed";
}

export interface DisclosureProps extends RenderProps<DisclosureRenderProps> {
  /** The key a `DisclosureGroup` tracks this disclosure by. */
  id?: Key;
  /** Ignored in a `DisclosureGroup`, which opens its sections by `expandedKeys`. */
  isExpanded?: boolean;
  /** Ignored in a `DisclosureGroup`: name the section in its `defaultExpandedKeys`. */
  defaultExpanded?: boolean;
  onExpandedChange?: (isExpanded: boolean) => void;
  isDisabled?: boolean;
  ref?: Ref<DirectHandle>;
}

/** What a `DisclosurePanel` reads from its `Disclosure`. */
export interface DisclosurePanelValue {
  isExpanded: boolean;
  panelId: string;
  triggerId: string;
}

export const DisclosurePanelContext = createContext<DisclosurePanelValue | null>(null);

const DISCLOSURE_CLASS_NAME = "flex flex-col gap-1";

/**
 * A heading with content that expands and collapses: a `Button slot="trigger"` toggles the
 * `DisclosurePanel`. Inside a `DisclosureGroup` its `id` is what the group tracks.
 */
export function Disclosure(given: DisclosureProps): ReactElement {
  const props = watchHandlerProps(given);
  const refProp = useRefProp(props);
  const group = useContext(DisclosureGroupStateContext);
  const generated = useId();
  const key = props.id ?? generated;
  const state = useDisclosureState(
    omitUndefined({
      isExpanded: group === null ? props.isExpanded : group.expandedKeys.has(key),
      defaultExpanded: props.defaultExpanded,
      onExpandedChange: (isExpanded: boolean) => {
        props.onExpandedChange?.(isExpanded);
        group?.toggleKey(key);
      },
    }),
  );
  const isDisabled = props.isDisabled === true || group?.isDisabled === true;
  const panel: DisclosurePanelValue = {
    isExpanded: state.isExpanded,
    panelId: `${generated}-panel`,
    triggerId: `${generated}-trigger`,
  };
  const trigger = provide(ButtonContext, {
    slots: {
      [DEFAULT_SLOT]: {},
      trigger: {
        variant: "quiet",
        className: "w-full justify-start text-start",
        id: panel.triggerId,
        "aria-expanded": state.isExpanded,
        isDisabled,
        onPress: () => state.toggle(),
      },
    },
  });
  const { children, ...resolved } = useRenderProps({
    ...props,
    values: {
      isExpanded: state.isExpanded,
      isDisabled,
      state: state.isExpanded ? "expanded" : "collapsed",
    },
    defaultClassName: DISCLOSURE_CLASS_NAME,
  });
  return createElement(
    DisclosurePanelContext.Provider,
    { value: panel },
    createElement(
      "div",
      toIntrinsicProps({
        ...resolved,
        ...(state.isExpanded ? { "data-expanded": "true" } : {}),
        id: typeof props.id === "string" ? props.id : undefined,
        ...refProp,
      }),
      createElement(Provider, { values: [trigger] }, content(children)),
    ),
  );
}
