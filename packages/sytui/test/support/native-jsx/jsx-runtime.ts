/**
 * Test-only JSX runtime for tests that describe a native tree as plain `{ kind, props, children }`
 * records for `artifactsFor`. It renders nothing and never reaches the application runtime.
 */
export interface NativeNode {
  readonly kind: string;
  readonly key: null;
  readonly props: Readonly<Record<string, unknown>>;
  readonly children: readonly NativeNode[];
}

export const Fragment = "fragment";

export function jsx(type: string, props: Readonly<Record<string, unknown>> | null): NativeNode {
  const { children, ...rest } = props ?? {};
  const list = (Array.isArray(children) ? children : [children]).flat();
  return {
    kind: type,
    key: null,
    props: rest,
    children: list.filter(
      (child): child is NativeNode => typeof child === "object" && child !== null,
    ),
  };
}

export const jsxs = jsx;
export const jsxDEV = jsx;

export declare namespace JSX {
  type Element = NativeNode;
  interface IntrinsicElements {
    [name: string]: Readonly<Record<string, unknown>>;
  }
  interface ElementChildrenAttribute {
    children: unknown;
  }
}
