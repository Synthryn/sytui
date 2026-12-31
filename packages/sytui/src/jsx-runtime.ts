/**
 * The automatic JSX runtime.
 *
 * @packageDocumentation
 * @public
 */
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import type { CSSProperties, JSX as ReactJSX, Key, ReactElement, ReactNode } from "react";
import type { CustomSurfaceProps, OverlayProps } from "./jsx/index.ts";

import type { HtmlIntrinsicElements } from "./html-elements.ts";

export { Fragment, jsx, jsxs };

export type ReactIntrinsicProps<Props> = Omit<Props, "children" | "style"> & {
  /** Flat CSS declarations. */
  readonly style?:
    | (Props extends { readonly style?: infer Style } ? Style : never)
    | (CSSProperties & { readonly [name: `--${string}`]: string | number | undefined });
  /** Not a prop, as on an HTML tag. */
  readonly onAction?: HtmlIntrinsicElements["div"]["onAction"];
  readonly children?: ReactNode;
  readonly key?: Key;
};

export namespace JSX {
  export type ElementType = ReactJSX.ElementType;
  export type Element = ReactElement;
  export interface ElementChildrenAttribute {
    readonly children: ReactNode;
  }
  export interface IntrinsicAttributes {
    readonly key?: Key;
  }
  export interface IntrinsicElements extends HtmlIntrinsicElements {
    readonly "custom-surface": ReactIntrinsicProps<CustomSurfaceProps>;
    readonly overlay: ReactIntrinsicProps<OverlayProps>;
  }
}
