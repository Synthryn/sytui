import * as React from "react";
import type { ReactElement } from "react";
import { createViewportElement, type AppSource, type UIElement } from "@sytui/jsx";
import { retainElementHostBoundary } from "@sytui/jsx/_internal/semantic-projection";

import { CATALOGUE_HOST } from "./catalogue.ts";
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

export interface NativeSourceProps<State> {
  /** A native source; the embedder keeps ownership and disposes it. */
  readonly source: AppSource<State>;
}

/**
 * Render a native `AppSource` inside a React tree. The source renders with
 * the live viewport when the frame is resolved, after React commits, and
 * re-renders whenever it notifies. The component subscribes while mounted
 * and never disposes the source.
 */
export function NativeSource<State>({ source }: NativeSourceProps<State>): ReactElement {
  const [version, invalidate] = React.useReducer((value: number) => value + 1, 0);
  React.useEffect(() => source.subscribe(invalidate), [source]);
  const element = React.useMemo(
    () => createViewportElement((context) => source.render(source.getSnapshot(), context)),
    // A notification without a new snapshot still re-renders the source.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [source, version],
  );
  return React.createElement(NativeElement, { element });
}
