import type {
  AppControls,
  DirectKeyEvent,
  DirectLayoutEvent,
  DirectPointerEvent,
  DirectRect,
  DirectStateEvent,
} from "../src/index.ts";
import type { HtmlIntrinsicElements } from "../src/html-elements.ts";

type Assert<Value extends true> = Value;
type IsEqual<Left, Right> = [Left] extends [Right]
  ? [Right] extends [Left]
    ? true
    : false
  : false;
type DivProps = HtmlIntrinsicElements["div"];

export type DivTakesPointerDown = Assert<
  IsEqual<NonNullable<DivProps["onPointerDown"]>, (event: DirectPointerEvent) => void>
>;
export type DivTakesHoverStart = Assert<
  IsEqual<NonNullable<DivProps["onHoverStart"]>, (event: DirectStateEvent) => void>
>;
export type DivTakesLayoutChange = Assert<
  IsEqual<NonNullable<DivProps["onLayoutChange"]>, (event: DirectLayoutEvent) => void>
>;
export type LayoutRectIsPublic = Assert<IsEqual<DirectLayoutEvent["rect"], DirectRect>>;
export type DivTakesKeyDownCapture = Assert<
  IsEqual<NonNullable<DivProps["onKeyDownCapture"]>, (event: DirectKeyEvent) => void>
>;
export type AppControlsNamesChordPending = Assert<
  IsEqual<NonNullable<AppControls["chordPending"]>, () => boolean>
>;
