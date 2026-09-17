import type { SytuiCommandInvocation, UIActionContext } from "./public-types.ts";

export function copyKeySequence(
  sequence: NonNullable<SytuiCommandInvocation["sequence"]>,
): NonNullable<UIActionContext["sequence"]> {
  return Object.freeze(
    sequence.map((stroke) =>
      Object.freeze({
        key: stroke.key,
        ...(stroke.modifiers === undefined
          ? {}
          : { modifiers: Object.freeze([...stroke.modifiers]) }),
      }),
    ),
  );
}
