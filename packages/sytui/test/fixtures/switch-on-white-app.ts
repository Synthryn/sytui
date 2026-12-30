// The app `switch-knob-pictures.test.ts` captures: a switched-on switch on a white card.
import { createElement, type ReactElement } from "react";
import { Switch } from "../../src/components/switch/index.ts";

export const App = (): ReactElement =>
  createElement(
    "div",
    { className: "flex w-full h-full items-start bg-white text-black" },
    createElement(Switch, { isSelected: true, "aria-label": "Wifi" }),
  );
