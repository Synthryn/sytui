import type { RenderContext, UIElement } from "@sytui/jsx";

/**
 * How the terminal host drives one React root: it renders a frame against its
 * render context, wakes on commits, and ends the root. Applications never see
 * this; the `sytui` facade attaches roots it creates.
 */
export interface ReactRootHost {
  subscribe(listener: () => void): () => void;
  /** Render the work React holds for this frame and return the committed tree. */
  render(context: RenderContext | undefined): UIElement;
  dispose(): void;
}

/**
 * The host rides on the root under a registered symbol, so a facade and a root
 * loaded as separate module instances (a duplicated install, a test loader)
 * still find each other.
 */
const HOST = Symbol.for("sytui.react.root-host");

export function attachReactRootHost(root: object, host: ReactRootHost): void {
  Object.defineProperty(root, HOST, { value: Object.freeze(host) });
}

export function reactRootHost(root: object): ReactRootHost {
  const host: unknown = Reflect.get(root, HOST);
  if (host === undefined) throw new TypeError("reactRootHost requires a root from createRoot");
  return host as ReactRootHost;
}
