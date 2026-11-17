import { createElement, type ReactElement } from "react";

import { useRenderContext } from "../src/react/index.ts";

import { createVirtualScreen } from "./host/virtual-screen.ts";

import { appOptions, type TestInput, type TestOutput } from "./public-facade-fixtures.ts";

import { staticSource, type TestFrameSource } from "./support/host-source.ts";
import type { SourceAppOptions } from "../src/host-source.ts";

export const READY = "ready";

export const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAAFElEQVR4nGP4z8AAR0jM/wzUkwAAOn4f4QhCQp4AAAAASUVORK5CYII=";

export function ready(): TestFrameSource<null> {
  return staticSource(createElement("text", null, READY));
}

/** A ready source whose subscription and disposal order is recorded. */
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

/** A ready source that fails to dispose after releasing what it owns. */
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

export function environmentOptions(input: TestInput, output: TestOutput, environment: object) {
  return {
    ...appOptions(input, output),
    advanced: { ...appOptions(input, output).advanced, environment },
  } as SourceAppOptions<null>;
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
