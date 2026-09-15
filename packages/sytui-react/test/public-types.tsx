/** @jsxImportSource @sytui/react */

import type { ReactElement } from "react";

export const typedCounter: ReactElement = (
  <view id={1n} semantics={{ role: "button", name: "typed" }}>
    <text className="fg-accent">typed</text>
  </view>
);
