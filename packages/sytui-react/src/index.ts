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
export { useSyncExternalStore } from "react";
