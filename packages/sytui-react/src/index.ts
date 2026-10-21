import { assertReactCompatibility } from "./compatibility.ts";
import * as React from "react";

assertReactCompatibility();

export { createRoot, ReactAdapterError } from "./root.ts";
export type {
  ReactAdapterErrorCode,
  ReactAppSource,
  ReactRoot,
  ReactRootListener,
  ReactRootOptions,
  ReactRootSnapshot,
  ReactRootStatus,
} from "./root.ts";
export type { ReactPrimitiveHandle, ReactPrimitiveType } from "./renderer.ts";
export type { JSX } from "./jsx-runtime.ts";
export type { ReactIntrinsicProps } from "./jsx-runtime.ts";
export type { UIActionContext, UIActionHandler } from "@sytui/jsx";
export {
  Box,
  Button,
  Column,
  Focusable,
  Panel,
  Row,
  Sidebar,
  Spacer,
  Stack,
  type ReactCatalogueComponent,
  type ReactCatalogueProps,
} from "./catalogue.ts";
export const useSyncExternalStore: typeof React.useSyncExternalStore = React.useSyncExternalStore;
