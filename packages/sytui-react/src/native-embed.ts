/**
 * Internal: places raw native element trees and native screen sources inside a
 * React tree. It exists for in-repo PTY, packed-contract and qualification
 * harnesses that must exercise the native route directly, and is reachable only
 * through `@sytui/react/_internal/host`. Applications author React components.
 */
import * as React from "react";
import type { ReactElement } from "react";
import { createViewportElement, type RenderContext, type UIElement } from "@sytui/jsx";
import { retainElementHostBoundary } from "@sytui/jsx/_internal/semantic-projection";

import { CATALOGUE_HOST } from "./catalogue.ts";
import { useRenderContext } from "./root-context.ts";
import type { PreparedCatalogue } from "./catalogue-virtual.ts";

const NO_PLACEHOLDERS: ReadonlyMap<UIElement, string> = new Map();

export interface NativeElementProps {
  /** A native element tree to place here unchanged. */
  readonly element: UIElement;
}

/**
 * Place a native element tree inside a React tree by identity. Its actions,
 * controllers, viewport factories and overlay invokers stay exactly as the
 * native code built them; nothing is rebuilt as React elements.
 */
export function NativeElement({ element }: NativeElementProps): ReactElement {
  const prepared = React.useMemo<PreparedCatalogue>(
    () => ({ element: retainElementHostBoundary(element), placeholders: NO_PLACEHOLDERS }),
    [element],
  );
  return React.createElement(CATALOGUE_HOST, {
    componentName: "Box",
    componentProps: {},
    references: { prepared },
  });
}

/**
 * A native screen that React embeds: a state snapshot, change notifications
 * and a render of the snapshot for the live viewport. It is not an application
 * host contract; the React root is the application, and the embedder owns and
 * disposes the screen.
 */
export interface NativeScreenSource<State, Context extends RenderContext = RenderContext> {
  getSnapshot(): State;
  subscribe(listener: () => void): () => void;
  render(state: State, context?: Context): UIElement;
  dispose(): void;
}

export interface NativeSourceProps<State> {
  /** A native screen; the embedder keeps ownership and disposes it. */
  readonly source: NativeScreenSource<State>;
  /**
   * The viewport the source renders for, when it is smaller than the frame's
   * (for example, content above a row of chrome). Defaults to the frame's.
   */
  readonly viewport?: Readonly<{ columns: number; rows: number }>;
}

/**
 * Render a native screen inside a React tree. The source renders with
 * the host's render context and the live viewport when the frame is
 * resolved, after React commits, and
 * re-renders whenever it notifies. The component subscribes while mounted
 * and never disposes the source.
 */
export function NativeSource<State>({ source, viewport }: NativeSourceProps<State>): ReactElement {
  const store = React.useMemo(() => {
    let revision = 0;
    return {
      getSnapshot: (): number => revision,
      subscribe: (listener: () => void): (() => void) =>
        source.subscribe(() => {
          // Controller notifications can change rendering without replacing the snapshot.
          revision += 1;
          listener();
        }),
    };
  }, [source]);
  const version = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  // The host context's fields (such as measured scroll) are read live; the
  // viewport is the one this subtree resolves with.
  const host = useRenderContext();
  const element = React.useMemo(
    () =>
      createViewportElement((context) =>
        source.render(source.getSnapshot(), { ...host, viewport: viewport ?? context.viewport }),
      ),
    // A notification without a new snapshot still re-renders the source.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [source, version, host, viewport?.columns, viewport?.rows],
  );
  return React.createElement(NativeElement, { element });
}
