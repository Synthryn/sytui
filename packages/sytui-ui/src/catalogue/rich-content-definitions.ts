import { LogViewer } from "../log-viewer.ts";
import { RichTextBlocks } from "../rich-text-blocks.ts";
import { Sparkline } from "./sparkline.ts";
import { component } from "./registry-support.ts";
import type { CatalogueDefinition } from "./registry-types.ts";
import {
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
