import { type ReactElement, type ReactNode } from "react";
import { defineCollectionItem, flattenChildren, itemNode } from "../shared/collections/index.ts";
import { MenuItem, type MenuItemProps } from "./menu-item.ts";

export interface SubmenuTriggerProps {
  /** A `MenuItem`, then the `Popover` holding the submenu's `Menu`. */
  children: ReactNode;
}

/** The props of a submenu's item node: the `MenuItem`'s own, plus the `Popover` element the `Menu` renders. */
export interface SubmenuItemProps extends MenuItemProps {
  submenu?: ReactElement;
}

function isMenuItem(node: ReactElement | undefined): node is ReactElement<MenuItemProps> {
  return node?.type === MenuItem;
}

/**
 * An item of a `Menu` that opens a submenu: its first child is the `MenuItem`, its second the
 * `Popover` with the submenu's `Menu`. ArrowRight (ArrowLeft in right-to-left locales), Enter,
 * Space or a press opens it; the `Menu` renders it, so this element is never mounted itself.
 */
export const SubmenuTrigger = defineCollectionItem(
  function SubmenuTrigger(_props: SubmenuTriggerProps): ReactElement | null {
    return null;
  },
  (props: SubmenuTriggerProps, context) => {
    const [item, submenu] = flattenChildren(props.children);
    if (!isMenuItem(item) || submenu === undefined) {
      throw new Error(
        "<SubmenuTrigger> needs a <MenuItem> first and the submenu's <Popover> second.",
      );
    }
    const itemProps = item.props;
    const node = itemNode(itemProps, context);
    const nodeProps: SubmenuItemProps = { ...itemProps, submenu };
    return { ...node, props: nodeProps };
  },
);
