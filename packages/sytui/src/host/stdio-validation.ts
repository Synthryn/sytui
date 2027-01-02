import {
  DEFAULT_TERMINAL_DIMENSIONS,
  parseTerminalDimensions,
  readStreamDimensions,
  type TerminalDimensions,
} from "./platform-adapter.ts";
import type { NodeHostClock } from "./host-node-contracts.ts";
import { enabledModes, providedBoolean, streamIsTTY } from "./stdio-utils.ts";
import {
  resolveScreenOptions,
  screenGeometry,
  type TerminalScreenGeometry,
  type TerminalScreenOptions,
} from "./screen.ts";
import type {
  StdioInputOwnership,
  StdioInputStream,
  StdioJobControlSignalSource,
  StdioOutputStream,
  StdioResizeSource,
  StdioSignalSource,
  StdioTerminalOptions,
} from "./stdio.ts";
import type { StdioTerminalMode } from "./stdio-mode.ts";
import { onProcessTerminal } from "./process-terminal.ts";

export interface StdioTerminalConfiguration {
  readonly clock: NodeHostClock | undefined;
  readonly dimensions: TerminalDimensions;
  readonly geometry: TerminalScreenGeometry;
  readonly input: StdioInputStream;
  readonly inputIsTTY: boolean;
  readonly inputOwnership: StdioInputOwnership | undefined;
  readonly jobControl: boolean;
  readonly jobControlResume: (() => void) | null;
  readonly jobControlSource: StdioJobControlSignalSource | null;
  readonly jobControlStop: (() => void) | null;
  readonly modes: readonly StdioTerminalMode[];
  readonly output: StdioOutputStream;
  readonly outputIsTTY: boolean;
  readonly processTerminal: boolean;
  readonly rawMode: boolean;
  readonly resizeSource: StdioResizeSource | null;
  readonly screen: TerminalScreenOptions;
  readonly signalSource: StdioSignalSource | null;
  readonly surfaceId: string;
}

export function resolveStdioTerminalConfiguration(
  options: StdioTerminalOptions,
): StdioTerminalConfiguration {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const inputIsTTY = providedBoolean(options.inputIsTTY, streamIsTTY(input));
  const outputIsTTY = providedBoolean(options.outputIsTTY, streamIsTTY(output));
  const interactive = inputIsTTY && outputIsTTY;
  const screen = resolveScreenOptions(
    options.screenMode,
    options.footerHeight,
    options.externalOutputMode,
  );
  const dimensions =
    parseTerminalDimensions(options.dimensions) ??
    (outputIsTTY ? readStreamDimensions(output) : null) ??
    (inputIsTTY ? readStreamDimensions(input) : null) ??
    DEFAULT_TERMINAL_DIMENSIONS;

  return Object.freeze({
    clock: options.clock,
    dimensions,
    geometry: screenGeometry(screen, dimensions),
    input,
    inputIsTTY,
    inputOwnership: options.inputOwnership,
    jobControl: options.jobControl === true,
    jobControlResume: options.jobControlResume ?? null,
    jobControlSource: options.jobControlSource ?? null,
    jobControlStop: options.jobControlStop ?? null,
    modes: enabledModes(options.modes, interactive),
    output,
    outputIsTTY,
    processTerminal: options.processTerminal ?? onProcessTerminal({ input, output }),
    rawMode: interactive && providedBoolean(options.rawMode, true),
    resizeSource: options.resizeSource ?? null,
    screen,
    signalSource: options.signalSource ?? null,
    surfaceId: options.surfaceId ?? "stdio-terminal",
  });
}
