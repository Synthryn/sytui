import * as React from "react";
import { createElement, Fragment, Profiler, type ReactElement, type ReactNode } from "react";
import type { DirectRoot } from "../react/index.ts";
import type { FrameProfiler } from "./profiler.ts";
import type { OverlayStore } from "./overlay-store.ts";

/** A small corner box with the last and p95 frame time and the frame rate; nothing while hidden. */
function ProfileOverlay({ store }: { readonly store: OverlayStore }): ReactElement | null {
  const label = React.useSyncExternalStore(store.subscribe, store.snapshot);
  if (label === null) return null;
  return createElement(
    "view",
    { className: "absolute top-0 right-0 bg-neutral-800 text-neutral-100 px-1" },
    createElement("text", null, label),
  );
}

/**
 * Wraps the application tree in the React `Profiler` that times each commit, with the overlay
 * beside it. Only called when profiling is on; the profiled tree otherwise never exists.
 */
export function profiledTree(
  element: ReactNode,
  profiler: FrameProfiler,
  root: Pick<DirectRoot, "renderTimings">,
): ReactElement {
  const tree = measuredTree(element, profiler, root);
  const { inspector } = profiler.options;
  return inspector === undefined ? tree : createElement(Fragment, null, tree, inspector.element);
}

function measuredTree(...[element, profiler, root]: Parameters<typeof profiledTree>): ReactElement {
  // Nobody reads the component times or can open the overlay.
  if (profiler.options.observedOnly === true) {
    return createElement(
      Profiler,
      { id: "sytui", onRender: (_id, _phase, duration) => profiler.reactCommit(duration, []) },
      element,
    );
  }
  return createElement(
    Profiler,
    {
      id: "sytui",
      onRender: (_id, _phase, actualDuration) =>
        profiler.reactCommit(actualDuration, root.renderTimings()),
    },
    element,
    createElement(ProfileOverlay, { store: profiler.overlay }),
  );
}
