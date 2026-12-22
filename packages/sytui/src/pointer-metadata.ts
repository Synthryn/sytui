import type {
  SytuiCommandInvocation,
  SytuiInputMouseEvent,
  SytuiInputPointerEvent,
} from "./public-types.ts";
import { pointerAxis } from "./core/interaction-pointer-metadata.ts";

/** Legacy host wheel events only carry `delta`, which is the vertical delta. */
export function normalizePublicMouseEvent(event: SytuiInputMouseEvent): SytuiInputPointerEvent {
  const pointer = {
    ...event,
    device: event.device ?? "mouse",
    pointerId: event.pointerId ?? 0,
    isPrimary: event.isPrimary ?? true,
    contactCount: event.contactCount ?? 1,
    contactPolicy: event.contactPolicy ?? "single-primary",
  };
  if (event.action !== "wheel") return Object.freeze(pointer);
  const deltaColumn = event.deltaColumn ?? 0;
  const deltaRow = event.deltaRow ?? event.delta;
  return Object.freeze({
    ...pointer,
    axis: pointerAxis(deltaColumn, deltaRow),
    deltaColumn,
    deltaRow,
  });
}

export function normalizePublicCommandInvocation(
  invocation: SytuiCommandInvocation,
): SytuiCommandInvocation {
  const pointer = invocation.pointer;
  if (pointer?.phase !== "wheel") return invocation;
  return Object.freeze({
    ...invocation,
    pointer: Object.freeze({
      ...pointer,
      axis: pointerAxis(pointer.deltaColumn, pointer.deltaRow),
    }),
  });
}
