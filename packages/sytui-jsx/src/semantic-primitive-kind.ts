import type { SceneNode } from "@sytui/spec";

import type { UIElement } from "./types.ts";

export function primitiveKind(element: UIElement): SceneNode["kind"] {
  switch (element.kind) {
    case "custom-surface":
      return "CustomSurface";
    case "input":
      return "Input";
    case "overlay":
      return "Overlay";
    case "portal":
      return "Portal";
    case "scroll-area":
      return "ScrollArea";
    case "text":
      return "Text";
    case "custom-paint":
    case "fragment":
    case "view":
      return "View";
  }
}
