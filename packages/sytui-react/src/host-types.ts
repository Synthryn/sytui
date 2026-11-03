import type { ReactNode } from "react";
import type { UIActionHandler, UIElement, UIElementKind, UIPropValue } from "@sytui/jsx";
import type { CatalogueBindingName } from "./catalogue.ts";
import type { ReactActionResolver, ReactActionState } from "./host-actions.ts";

export type ReactPrimitiveType = Exclude<UIElementKind, "fragment">;
type ReactHostProps = Readonly<Record<string, unknown>>;

export type { ReactActionResolver } from "./host-actions.ts";

export interface ReactPrimitiveHandle {
  readonly kind: ReactPrimitiveType | "text";
  readonly id: string | null;
}

interface ReactHostRoot {
  readonly kind: "root";
  readonly children: ReactHostNode[];
  readonly onCommit: () => void;
  nextKey: bigint;
}

interface CatalogueHostState {
  readonly name: CatalogueBindingName;
  readonly props: Readonly<Record<string, UIPropValue>>;
  readonly controller: object | undefined;
  readonly references: Readonly<Record<string, unknown>>;
  readonly onAction: UIActionHandler | undefined;
}

interface ReactHostElement {
  readonly kind: "element";
  readonly type: ReactPrimitiveType;
  readonly key: string;
  readonly props: Map<string, UIPropValue>;
  onAction: UIActionHandler | undefined;
  slot:
    | {
        readonly name: string;
        readonly itemIndex: number | undefined;
        readonly path: readonly (string | number)[] | undefined;
      }
    | undefined;
  actionOwners: Map<string, object>;
  readonly children: ReactHostNode[];
  catalogue: CatalogueHostState | undefined;
  readonly nativeNodes: Map<string, ReactActionState>;
  parent: ReactHostParent | null;
  hidden: boolean;
}

interface ReactHostText {
  readonly kind: "text";
  text: string;
  parent: ReactHostParent | null;
  hidden: boolean;
}

type ReactHostNode = ReactHostElement | ReactHostText;
type ReactHostParent = ReactHostElement | ReactHostRoot;

/**
 * Lets a root hold React's scheduled work until the host renders a frame.
 * While `active()`, scheduled work waits for `flush()`; `requestFrame()` asks
 * the host for that frame.
 */
export interface ReactHostFrameGate {
  active(): boolean;
  requestFrame(): void;
}

export interface ReactHostRootController {
  render(element: ReactNode): void;
  flush(): void;
  flushSync(action: () => void): void;
  unmount(): void;
  toElement(resolveAction: ReactActionResolver): UIElement;
}

interface ReactOpaqueRoot {
  readonly current: unknown;
}

interface ReactHostContext {
  readonly renderer: "sytui";
}

export type {
  ReactHostProps,
  ReactHostRoot,
  ReactHostElement,
  ReactHostText,
  ReactHostNode,
  ReactHostParent,
  ReactOpaqueRoot,
  ReactHostContext,
};
