import type { ReactElement } from "react";

export const typedCounter: ReactElement = (
  <view id={1n} semantics={{ role: "button", name: "typed" }}>
    <text className="fg-accent">typed</text>
  </view>
);

export const typedCallback: ReactElement = (
  <view
    bindings={[{ commandId: "typed", keyboardRoutes: [{ keys: ["Enter"] }] }]}
    onAction={(context) => {
      const nodeId: string = context.nodeId;
      const route: "keyboard" | "pointer" | "programmatic" = context.inputRoute;
      void nodeId;
      void route;
      // @ts-expect-error semantic callbacks do not receive browser events.
      const browserEvent: { readonly preventDefault: () => void } = context;
      void browserEvent;
    }}
  />
);

// @ts-expect-error callbacks receive semantic action context, not a string.
export const wrongCallback: ReactElement = <view onAction={(_event: string) => undefined} />;
// @ts-expect-error unknown host props are rejected.
export const unknownProp: ReactElement = <view mystery="not supported" />;
// @ts-expect-error browser callback names are not a terminal event API.
export const browserCallback: ReactElement = <view onClick={() => undefined} />;
// @ts-expect-error unknown intrinsic elements are rejected.
export const unknownElement: ReactElement = <button />;
