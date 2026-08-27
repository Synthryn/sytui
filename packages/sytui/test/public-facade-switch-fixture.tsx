/** @jsxImportSource @sytui/jsx */

import type { TextInputController } from "@sytui/controllers";
import { Input, Text } from "@sytui/ui";
import type { UIElement } from "@sytui/jsx";

export function renderSwitchInput(
  state: "first" | "second",
  first: TextInputController,
  second: TextInputController,
): UIElement {
  return (
    <view>
      <Text>{state}</Text>
      {state === "first" ? (
        <Input id={701n} controller={first} />
      ) : (
        <Input id={702n} controller={second} />
      )}
    </view>
  );
}
