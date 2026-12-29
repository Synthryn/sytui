import { createElement, type ReactElement } from "react";

import { useRenderContext } from "../src/react/index.ts";

import { createVirtualScreen } from "../src/testing-virtual-screen.ts";

import type { TestOutput } from "./public-facade-fixtures.ts";

import { staticSource, type TestFrameSource } from "./support/host-source.ts";

export const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAAFElEQVR4nGP4z8AAR0jM/wzUkwAAOn4f4QhCQp4AAAAASUVORK5CYII=";

export function ready(): TestFrameSource<null> {
  return staticSource(createElement("text", null, "ready"));
}

export function trackedSource(events: string[]): TestFrameSource<null> {
  const base = ready();
  return Object.freeze({
    ...base,
    subscribe: (listener: () => void): (() => void) => {
      events.push("subscribe");
      const unsubscribe = base.subscribe(listener);
      return (): void => {
        events.push("unsubscribe");
        unsubscribe();
      };
    },
    dispose: (): void => {
      events.push("dispose");
      base.dispose();
    },
  });
}

export function failingDisposeSource(failure: Error): TestFrameSource<null> {
  const base = ready();
  return Object.freeze({
    ...base,
    dispose: (): void => {
      base.dispose();
      throw failure;
    },
  });
}

export function styledText(className: string): TestFrameSource<null> {
  return staticSource(createElement("text", { className }, "styled"));
}

export function Viewport(props: {
  readonly seen: Array<Readonly<{ readonly columns: number; readonly rows: number }>>;
}): ReactElement {
  const { viewport } = useRenderContext();
  props.seen.push(viewport);
  return createElement("text", null, "viewport");
}

export function Failing(props: { readonly failed: boolean; readonly label: string }): ReactElement {
  if (props.failed) throw new Error("source refresh failed");
  return createElement("text", null, props.label);
}

export function cellsOf(output: TestOutput) {
  const screen = createVirtualScreen(output.columns, output.rows);
  screen.apply(Uint8Array.from(output.bytes));
  return screen.snapshot();
}

export function outputText(output: TestOutput): string {
  return new TextDecoder().decode(Uint8Array.from(output.bytes));
}

export const STYLED = "font-bold text-cyan-500 bg-black";
