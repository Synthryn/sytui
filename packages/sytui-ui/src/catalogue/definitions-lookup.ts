import { DocumentEditorController } from "@sytui/controllers";
import type { UIElement } from "@sytui/jsx";

import { Image, Media } from "../media.ts";
import { VirtualizedList } from "../virtualized-list.ts";
import { deferredComponent } from "./registry-support.ts";
import { isMediaProps, isVirtualizedListOptions } from "./definitions-validation.ts";

export const responsiveShellImplementation = deferredComponent("ResponsiveShell");
export const drawerImplementation = deferredComponent("Drawer");
export const sheetImplementation = deferredComponent("Sheet");

export const virtualizedListImplementation = (props: unknown): UIElement => {
  if (!isVirtualizedListOptions(props)) throw new Error("invalid virtualized list example");
  return VirtualizedList(props);
};
export const mediaImplementation = (props: unknown): UIElement => {
  if (!isMediaProps(props)) throw new Error("invalid media example");
  return Media(props);
};
export const imageImplementation = (props: unknown): UIElement => {
  if (!isMediaProps(props)) throw new Error("invalid image example");
  return Image(props);
};
export const documentEditorExample = (): unknown => ({
  controller: new DocumentEditorController("Example document"),
});
