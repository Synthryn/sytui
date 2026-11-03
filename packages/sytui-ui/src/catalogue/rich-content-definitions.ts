import { Canvas } from "../canvas.ts";
import { Icon } from "../icon.ts";
import { LogViewer } from "../log-viewer.ts";
import { RichTextBlocks } from "../rich-text-blocks.ts";
import { Sparkline } from "./sparkline.ts";
import { component } from "./registry-support.ts";
import type { CatalogueDefinition } from "./registry-types.ts";
import {
  CANVAS_EXAMPLE,
  CANVAS_PROPS,
  ICON_EXAMPLE,
  ICON_PROPS,
  LOG_VIEWER_EXAMPLE,
  LOG_VIEWER_PROPS,
  RICH_TEXT_BLOCK_EXAMPLE,
  RICH_TEXT_BLOCK_PROPS,
  SPARKLINE_EXAMPLE,
  SPARKLINE_PROPS,
} from "./rich-content-props.ts";

export function richContentDefinitions(states: readonly string[]): readonly CatalogueDefinition[] {
  return [
    component(
      RichTextBlocks,
      "RichTextBlocks",
      "content",
      RICH_TEXT_BLOCK_PROPS,
      states,
      RICH_TEXT_BLOCK_EXAMPLE,
      RICH_TEXT_BLOCK_EXAMPLE,
    ),
    component(
      Canvas,
      "Canvas",
      "content",
      CANVAS_PROPS,
      states,
      CANVAS_EXAMPLE,
      CANVAS_EXAMPLE,
      [],
      undefined,
      undefined,
      '<Canvas width={4} height={2} alt="Blue square" shapes={[{ path: "M 0 0 L 24 0 L 24 24 L 0 24 Z", fill: "#3b82f6" }]} />',
    ),
    component(
      Icon,
      "Icon",
      "content",
      ICON_PROPS,
      states,
      ICON_EXAMPLE,
      ICON_EXAMPLE,
      [],
      undefined,
      undefined,
      '<Icon name="check" label="ok"/>',
    ),
    component(Sparkline, "Sparkline", "content", SPARKLINE_PROPS, states, SPARKLINE_EXAMPLE),
    component(
      LogViewer,
      "LogViewer",
      "content",
      LOG_VIEWER_PROPS,
      states,
      LOG_VIEWER_EXAMPLE,
      LOG_VIEWER_EXAMPLE,
      ["LogView"],
    ),
  ];
}
