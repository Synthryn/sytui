import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import type { Key, ReactElement, ReactNode } from "react";
import type {
  CustomPaintProps,
  CustomSurfaceProps,
  InputProps,
  OverlayProps,
  PortalProps,
  ScrollAreaProps,
  TextProps,
  ViewProps,
} from "@sytui/jsx";

export { Fragment, jsx, jsxs };

type ReactIntrinsicProps<Props> = Omit<Props, "children"> & {
  readonly children?: ReactNode;
  readonly key?: Key;
};

export namespace JSX {
  export type Element = ReactElement;
  export interface ElementChildrenAttribute {
    readonly children: ReactNode;
  }
  export interface IntrinsicAttributes {
    readonly key?: Key;
  }
  export interface IntrinsicElements {
    readonly "custom-paint": ReactIntrinsicProps<CustomPaintProps>;
    readonly "custom-surface": ReactIntrinsicProps<CustomSurfaceProps>;
    readonly input: ReactIntrinsicProps<InputProps>;
    readonly overlay: ReactIntrinsicProps<OverlayProps>;
    readonly portal: ReactIntrinsicProps<PortalProps>;
    readonly "scroll-area": ReactIntrinsicProps<ScrollAreaProps>;
    readonly text: ReactIntrinsicProps<TextProps>;
    readonly view: ReactIntrinsicProps<ViewProps>;
  }
}
