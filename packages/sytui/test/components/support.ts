import { createElement, type ReactElement } from "react";
import { vi } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import type { AccessibilitySnapshot } from "../../src/spec/index.ts";
import {
  createVirtualScreen,
  type VirtualCell,
  type VirtualScreen,
  type VirtualScreenSnapshot,
} from "../host/virtual-screen.ts";
import * as host from "../../src/host-app.ts";
import type { SytuiApp, SytuiAppOptions } from "../../src/facade-types.ts";
import { render, type RenderOptions, type RenderResult } from "../../src/testing.ts";

/** Loop tests check for leaks, not speed: a loaded machine runs them several times slower. */
export const STRESS_TIMEOUT_MS = 30_000;

/**
 * Timers and `Date` that move only when the test advances them, so a slow machine cannot use up a
 * delay. The host shutdown waits on timers: go back to the real clock before unmounting.
 */
export const FROZEN_CLOCK: Parameters<typeof vi.useFakeTimers>[0] = {
  toFake: ["setTimeout", "clearTimeout", "Date"],
};

/** The scripted terminal output of a mounted app: set its size, then emit `resize`. */
export interface ScriptedOutput {
  columns?: number;
  rows?: number;
  emit: (event: string) => boolean;
}

function isScriptedOutput(value: object): value is ScriptedOutput {
  return "emit" in value && typeof value.emit === "function";
}

export type Mounted = RenderResult & {
  readonly accessibility: () => AccessibilitySnapshot;
  /** The painted cell of the label's first character; only with `{ painted: true }`. */
  readonly cell: (label: string) => VirtualCell;
  /** Only with `{ painted: true }`. */
  readonly cellAt: (row: number, column: number) => VirtualCell;
  /** Terminal writes so far, one per presented frame; only with `{ painted: true }`. */
  readonly writes: () => number;
  /** The focused input puts it on its caret; only with `{ painted: true }`. */
  readonly cursor: () => VirtualScreenSnapshot["cursor"];
};

const CORNER_ID: object = { "data-testid": "corner" };

export const cornerButton = createElement(
  "view",
  { className: "flex flex-col h-full w-full justify-end" },
  createElement(
    "view",
    { className: "self-end" },
    createElement(Button, { ...CORNER_ID, size: "sm" }, "Go"),
  ),
);

const open: RenderResult[] = [];

/** Cell-route rounded ends are decoration in the padding of a filled box: read them as the padding. */
export const withoutCaps = (text: string): string => text.replaceAll(/[▐▌]/gu, " ");

export function onlyOutput(outputs: readonly ScriptedOutput[]): ScriptedOutput {
  const [output] = outputs;
  if (output === undefined) throw new Error("the app was not created");
  return output;
}

/**
 * `render` plus read access to the published accessibility snapshot, and with `painted` the
 * terminal cells read back from the written bytes. Pair with `unmountAll`.
 */
export async function mount(
  element: ReactElement,
  options?: RenderOptions & {
    readonly painted?: boolean;
    /** Called when the app is created, before it starts. */
    readonly onOutput?: (output: ScriptedOutput) => void;
    readonly onFrameAccessibility?: SytuiAppOptions["onFrameAccessibility"];
  },
): Promise<Mounted> {
  const create = host.createSourceApp;
  const apps: SytuiApp<unknown>[] = [];
  let screen: VirtualScreen | null = null;
  let size = "";
  let written = 0;
  const spy = vi.spyOn(host, "createSourceApp").mockImplementation((appOptions) => {
    const output = appOptions.advanced?.output;
    if (output !== undefined && isScriptedOutput(output)) options?.onOutput?.(output);
    if (options?.painted === true && output !== undefined) {
      output.write = (chunk?: unknown, ...rest: unknown[]): boolean => {
        const bytes = chunk instanceof Uint8Array ? chunk : new TextEncoder().encode(String(chunk));
        const key = `${output.columns ?? 80}x${output.rows ?? 24}`;
        if (screen === null || key !== size)
          screen = createVirtualScreen(output.columns ?? 80, output.rows ?? 24);
        size = key;
        written += 1;
        screen.apply(bytes);
        for (const argument of rest)
          if (typeof argument === "function") Reflect.apply(argument, undefined, []);
        return true;
      };
    }
    const app = create(
      options?.onFrameAccessibility === undefined
        ? appOptions
        : { ...appOptions, onFrameAccessibility: options.onFrameAccessibility },
    );
    apps.push(app);
    return app;
  });
  try {
    const result = await render(element, options);
    open.push(result);
    return {
      ...result,
      accessibility: () => {
        const snapshot = apps.at(-1)?.interaction.artifacts?.accessibility;
        if (snapshot === undefined) throw new Error("no accessibility snapshot published");
        return snapshot;
      },
      cell: (label) => {
        if (screen === null) throw new Error("nothing painted (mount with { painted: true })");
        const { rows, cells } = screen.snapshot();
        const row = rows.findIndex((text) => text.includes(label));
        const found = cells[row]?.[rows[row]?.indexOf(label) ?? -1];
        if (found === undefined) throw new Error(`label ${label} is not painted`);
        return found;
      },
      cellAt: (row, column) => {
        if (screen === null) throw new Error("nothing painted (mount with { painted: true })");
        const found = screen.snapshot().cells[row]?.[column];
        if (found === undefined) throw new Error(`no cell at row ${row}, column ${column}`);
        return found;
      },
      writes: () => written,
      cursor: () => {
        if (screen === null) throw new Error("nothing painted (mount with { painted: true })");
        return screen.snapshot().cursor;
      },
    };
  } finally {
    spy.mockRestore();
  }
}

export async function unmountAll(): Promise<void> {
  for (const result of open.splice(0)) await result.unmount();
}
