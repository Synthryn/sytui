import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import type { CSSProperties, JSX as ReactJSX, Key, ReactElement, ReactNode } from "react";
import type {
  CustomSurfaceProps,
  InputProps,
  OverlayProps,
  PortalProps,
  ScrollAreaProps,
  TextProps,
  ViewProps,
  UIActionHandler,
} from "@sytui/jsx";

export { Fragment, jsx, jsxs };

export type ReactIntrinsicProps<Props> = Omit<Props, "children" | "style"> & {
  /** Flat CSS declarations on the direct path; nested styles belong to the legacy bridge. */
  readonly style?:
    | (Props extends { readonly style?: infer Style } ? Style : never)
    | (CSSProperties & { readonly [name: `--${string}`]: string | number | undefined });
  /** Handle the semantic routes declared in bindings, after this tree commits. */
  readonly onAction?: UIActionHandler;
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
  export interface IntrinsicElements {
    readonly "custom-surface": ReactIntrinsicProps<CustomSurfaceProps>;
    readonly input: ReactIntrinsicProps<InputProps>;
    readonly overlay: ReactIntrinsicProps<OverlayProps>;
    readonly portal: ReactIntrinsicProps<PortalProps>;
    readonly "scroll-area": ReactIntrinsicProps<ScrollAreaProps>;
    readonly text: ReactIntrinsicProps<TextProps>;
    readonly view: ReactIntrinsicProps<ViewProps>;
  }
}
