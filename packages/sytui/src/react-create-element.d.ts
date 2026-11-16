import type {
  Attributes,
  FunctionComponent,
  FunctionComponentElement,
  ReactNode,
} from "react";

// React's `createElement` tries its string-tag overloads before the component one, and each failed
// attempt instantiates DOM attribute types per call. This copy of the component overload, declared
// first, resolves component calls at once; the doc modules alone make ~1500 such calls, and without
// it `tsc -p tsconfig.build.json` peaks near 1.7 GB.
declare module "react" {
  // oxlint-disable-next-line typescript/ban-types, typescript/no-empty-object-type -- the constraint of React's own overload
  function createElement<P extends {}>(
    type: FunctionComponent<P>,
    props?: (Attributes & P) | null,
    ...children: ReactNode[]
  ): FunctionComponentElement<P>;
}
