import type { ReactRoot } from "@sytui/react";
import { reactRootHost } from "@sytui/react/_internal/host";
import type { FrameSource } from "./frame-producer.ts";
import type { RenderContext } from "./public-types.ts";

/** The frame producer that lets the internal source host drive one React root. */
export function reactRootFrameSource(root: ReactRoot): FrameSource<null> {
  const host = reactRootHost(root);
  return Object.freeze({
    getSnapshot: (): null => null,
    subscribe: (listener: () => void) => host.subscribe(listener),
    render: (_state: null, context?: RenderContext) => host.render(context),
    dispose: () => host.dispose(),
  });
}
