import type { Environment } from "./env/env.ts";
import type { SytuiResolvedConfig } from "./config/types.ts";
import type { SytuiApp } from "./facade-types.ts";
import type { InlineBridge } from "./inline-bridge.ts";
import type { AppServices } from "./react/index.ts";
import { acceptClipboardReply } from "./terminal-services/clipboard-read.ts";
import { acceptProgramStatusReply } from "./terminal-services/program-status.ts";
import { acceptTerminalColorsReply } from "./terminal-services/terminal-colors.ts";
import {
  detectTerminalEnvironment,
  observedReader,
  stableReader,
} from "./terminal-services/environment.ts";

/** `started` is read lazily: the app does not exist yet when this is built. */
export function createAppServices(request: {
  readonly exit: () => void;
  readonly started: () => SytuiApp<null>;
  readonly notifications: () => {
    readonly route: SytuiResolvedConfig["notifications"];
    readonly bell: boolean;
  };
  readonly inline: InlineBridge;
  /** What describes the terminal when it is not the process's own. */
  readonly variables?: Environment | undefined;
  /** What the configuration asks of pixels; read once the run has resolved it. */
  readonly pixels?: () => Pick<SytuiResolvedConfig, "text" | "layout">;
}): AppServices {
  const { exit, started, inline } = request;
  return {
    get terminalText() {
      return request.pixels?.().text === "terminal";
    },
    get pixelLayout() {
      return request.pixels?.().layout === "pixels";
    },
    exit,
    inline,
    clearScrollback: () => inline.clearScrollback(),
    setWorkingDirectory: (path) => {
      inline.setWorkingDirectory(path);
    },
    suspend: () => {
      started().suspend();
    },
    repaint: () => {
      started().repaint();
    },
    withTerminal: async (work) => started().withTerminal(work),
    setMouseReporting: (reporting) => {
      started().setMouseReporting(reporting);
    },
    clipboard: {
      write: async (text, target) => started().clipboard.write(text, target),
      read: async (readOptions) => started().clipboard.read(readOptions),
      receivePaste: async (text, pasteOptions) =>
        started().clipboard.receivePaste(text, pasteOptions),
    },
    notify: async (notification) =>
      started().notify({ ...request.notifications(), ...notification }),
    terminalTitle: async (title) => started().terminalTitle(title),
    writeSequence: async (sequence) => started().writeSequence(sequence),
    terminalProgress: async (progress) => started().terminalProgress(progress),
    programStatusSupport: async () => started().programStatusSupport(),
    terminalColors: async () => started().terminalColors(),
    onTerminalReply: (reply) =>
      acceptClipboardReply(started().clipboard, reply) ||
      acceptProgramStatusReply(started().programStatusSupport, reply) ||
      acceptTerminalColorsReply(started().terminalColors, reply),
    chordPending: () => (started().interaction.snapshot.keySequence?.pending.length ?? 0) > 0,
    environment: observedReader(
      (listener) => started().capabilities.subscribe(listener),
      stableReader(() => detectTerminalEnvironment(request.variables, started().capabilities)),
    ),
    capabilitySnapshot: stableReader(() => started().capabilities.snapshot),
    capabilities: {
      get snapshot() {
        return started().capabilities.snapshot;
      },
      get pointer() {
        return started().capabilities.pointer;
      },
      get: (feature) => started().capabilities.get(feature),
      supports: (feature) => started().capabilities.supports(feature),
      subscribe: (listener) => started().capabilities.subscribe(listener),
    },
  };
}
