import type * as React from "react";
import type * as SyTUI from "../../../src/index.ts";

export interface Scenario {
  readonly name: string;
  readonly make: () => React.ReactElement;
  readonly steps: readonly string[];
}

export function scenarios(
  suite: "components" | "forms",
  S: typeof SyTUI,
  React: typeof React,
  log: string[],
): Scenario[];
