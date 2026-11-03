import type { AuthorStyle } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import { setStyleBackground } from "./native-background-trace-private.ts";
import { cloneGradient, cloneShadow } from "./style-rich.ts";
import { clearLayoutApproximation } from "./style-utility-sizing.ts";
import { cloneLength, validateAuthorStyle } from "./style-validation.ts";

export function applyAuthorStyle(
  target: MutableStyle,
  patch: AuthorStyle | undefined,
  label: string,
): void {
  if (patch === undefined) return;
  validateAuthorStyle(patch, label);
  applyLayoutPatch(target, patch.layout);
  applyPaintPatch(target, patch.paint);
  applyInteractionPatch(target, patch.interaction);
  if (patch.glyphProfile !== undefined) target.glyphProfile = patch.glyphProfile;
}

function applyLayoutPatch(target: MutableStyle, layout: AuthorStyle["layout"] | undefined): void {
  if (layout === undefined) return;
  if (layout.direction !== undefined) target.layout.direction = layout.direction;
  if (layout.width !== undefined) {
    target.layout.width = cloneLength(layout.width);
    clearLayoutApproximation(target, "width");
  }
  if (layout.height !== undefined) {
    target.layout.height = cloneLength(layout.height);
    clearLayoutApproximation(target, "height");
  }
  if (layout.gap !== undefined) target.layout.gap = layout.gap;
  if (layout.justify !== undefined) target.layout.justify = layout.justify;
  if (layout.align !== undefined) target.layout.align = layout.align;
  if (layout.textAlign !== undefined) target.layout.textAlign = layout.textAlign;
  applyLayoutPadding(target, layout);
  if (layout.overflow !== undefined) {
    target.layout.overflow = layout.overflow;
    target.layout.overflowX = undefined;
    target.layout.overflowY = undefined;
  }
  if (layout.overflowX !== undefined) target.layout.overflowX = layout.overflowX;
  if (layout.overflowY !== undefined) target.layout.overflowY = layout.overflowY;
  if (layout.scrollbarWidth !== undefined) target.layout.scrollbarWidth = layout.scrollbarWidth;
  if (layout.minWidth !== undefined) target.layout.minWidth = layout.minWidth;
  if (layout.minHeight !== undefined) target.layout.minHeight = layout.minHeight;
  if (layout.flexGrow !== undefined) target.layout.flexGrow = layout.flexGrow;
  if (layout.flexShrink !== undefined) target.layout.flexShrink = layout.flexShrink;
  if (layout.flexBasis !== undefined) target.layout.flexBasis = cloneLength(layout.flexBasis);
}

function applyLayoutPadding(
  target: MutableStyle,
  layout: NonNullable<AuthorStyle["layout"]>,
): void {
  if (layout.padding !== undefined) {
    target.layout.padding = layout.padding;
    target.layout.paddingTop = layout.padding;
    target.layout.paddingRight = layout.padding;
    target.layout.paddingBottom = layout.padding;
    target.layout.paddingLeft = layout.padding;
  }
  if (layout.paddingTop !== undefined) target.layout.paddingTop = layout.paddingTop;
  if (layout.paddingRight !== undefined) target.layout.paddingRight = layout.paddingRight;
  if (layout.paddingBottom !== undefined) target.layout.paddingBottom = layout.paddingBottom;
  if (layout.paddingLeft !== undefined) target.layout.paddingLeft = layout.paddingLeft;
}

function applyPaintPatch(target: MutableStyle, paint: AuthorStyle["paint"] | undefined): void {
  if (paint === undefined) return;
  if (paint.foreground !== undefined) target.paint.foreground = paint.foreground;
  if (paint.background !== undefined) setStyleBackground(target, paint.background);
  if (paint.emphasis !== undefined) target.paint.emphasis = [...paint.emphasis];
  if (paint.border !== undefined) target.paint.border = paint.border;
  if (paint.borderWidth !== undefined) {
    target.paint.borderWidthsExplicit = true;
    target.paint.borderWidth = paint.borderWidth;
    target.paint.borderTopWidth = paint.borderWidth;
    target.paint.borderRightWidth = paint.borderWidth;
    target.paint.borderBottomWidth = paint.borderWidth;
    target.paint.borderLeftWidth = paint.borderWidth;
  }
  if (paint.borderTopWidth !== undefined) {
    target.paint.borderWidthsExplicit = true;
    target.paint.borderTopWidth = paint.borderTopWidth;
  }
  if (paint.borderRightWidth !== undefined) {
    target.paint.borderWidthsExplicit = true;
    target.paint.borderRightWidth = paint.borderRightWidth;
  }
  if (paint.borderBottomWidth !== undefined) {
    target.paint.borderWidthsExplicit = true;
    target.paint.borderBottomWidth = paint.borderBottomWidth;
  }
  if (paint.borderLeftWidth !== undefined) {
    target.paint.borderWidthsExplicit = true;
    target.paint.borderLeftWidth = paint.borderLeftWidth;
  }
  if (paint.truncate !== undefined) {
    target.paint.truncate = paint.truncate;
    if (paint.truncate) {
      target.layout.overflow = "clip";
      target.layout.overflowX = undefined;
      target.layout.overflowY = undefined;
    }
  }
  if (paint.radius !== undefined) target.paint.radius = paint.radius;
  if (paint.cornerRadii !== undefined)
    target.paint.cornerRadii = Object.freeze({ ...paint.cornerRadii });
  if (paint.gradient !== undefined) target.paint.gradient = cloneGradient(paint.gradient);
  if (paint.shadow !== undefined) target.paint.shadow = cloneShadow(paint.shadow);
  if (paint.opacity !== undefined) target.paint.opacity = paint.opacity;
}

function applyInteractionPatch(
  target: MutableStyle,
  interaction: AuthorStyle["interaction"] | undefined,
): void {
  if (interaction === undefined) return;
  if (interaction.disabled !== undefined) target.interaction.disabled = interaction.disabled;
  if (interaction.focusable !== undefined) target.interaction.focusable = interaction.focusable;
  if (interaction.pointerEvents !== undefined) {
    target.interaction.pointerEvents = interaction.pointerEvents;
  }
}
