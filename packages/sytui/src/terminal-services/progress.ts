import { writeSync } from "node:fs";
import type {
  SytuiEnvironment,
  SytuiProgress,
  SytuiTerminalProgress,
  SytuiTerminalProgressReceipt,
} from "../capabilities.ts";
import { passthroughFor, wrapForMultiplexer } from "./sequences.ts";
import { noteProgress } from "../host/held-output.ts";
import { writeSequence, type SequenceSessionSource } from "./send.ts";

type Refusal = Extract<SytuiTerminalProgressReceipt, { readonly set: false }>;

function refused(reason: Refusal["reason"], message: string): Refusal {
  return Object.freeze({ set: false, reason, message });
}

const SET: SytuiTerminalProgressReceipt = Object.freeze({ set: true });

/** Terminal progress for an app without a physical native terminal. */
export const UNAVAILABLE_TERMINAL_PROGRESS: SytuiTerminalProgress = () =>
  Promise.resolve(refused("unavailable", "terminal progress needs a native physical terminal"));

/** ConEmu's `OSC 9 ; 4` states. Other terminals may read `OSC 9` as a notification. */
const STATE_CODE = { normal: 1, error: 2, indeterminate: 3, paused: 4 } as const;
const REMOVE = "\x1b]9;4;0;\x07";

/** Whether the `major.minor` at the start of `version` is at least the given one. */
function atLeast(version: string, major: number, minor: number): boolean {
  const [first = 0, second = 0] = version.split(".", 2).map((part) => Number.parseInt(part, 10));
  return first > major || (first === major && second >= minor);
}

function showsProgress({ terminal, evidence }: SytuiEnvironment): boolean {
  if (terminal.value === "ghostty" || terminal.value === "windows-terminal") return true;
  // Older versions of both show a notification instead. Kitty names its version only when asked.
  if (terminal.value === "kitty") {
    const version = /^kitty\((?<version>[^)]*)/iu.exec(evidence.replies?.version ?? "");
    return atLeast(version?.groups?.["version"] ?? "", 0, 47);
  }
  if (terminal.value !== "iterm") return false;
  return atLeast(evidence.variables["TERM_PROGRAM_VERSION"] ?? "", 3, 6);
}

/** The `OSC 9 ; 4` body for `progress`, or `null` when its numbers are not ones `<progress>` takes. */
function progressSequence(progress: SytuiProgress): string | null {
  const { value, max = 1, state = "normal" } = progress;
  if (!Number.isFinite(max) || max <= 0) return null;
  if (value === undefined) return `\x1b]9;4;${STATE_CODE.indeterminate};\x07`;
  if (!Number.isFinite(value)) return null;
  const percent = Math.round((Math.min(max, Math.max(0, value)) / max) * 100);
  return `\x1b]9;4;${STATE_CODE[state]};${percent}\x07`;
}

/**
 * Progress on the terminal's tab or taskbar, through the bridge's current native session. It is
 * removed when the app closes.
 */
export function nativeTerminalProgress(
  bridge: SequenceSessionSource,
  environment: () => SytuiEnvironment,
): {
  readonly terminalProgress: SytuiTerminalProgress;
  readonly restore: () => Promise<void>;
} {
  let shown = false;
  const bytes = (sequence: string): Uint8Array =>
    wrapForMultiplexer(new TextEncoder().encode(sequence), passthroughFor(environment()));
  // `process.exit()` closes nothing, so the progress is removed here.
  const atExit = (): void => {
    try {
      writeSync(1, bytes(REMOVE));
    } catch {
      // The terminal is gone, and the process is ending.
    }
  };
  const setShown = (value: boolean): void => {
    shown = value;
    noteProgress(value ? new TextDecoder().decode(bytes(REMOVE)) : "");
    process.removeListener("exit", atExit);
    if (value) process.on("exit", atExit);
  };
  const terminalProgress: SytuiTerminalProgress = async (progress) => {
    const sequence = progress === null ? REMOVE : progressSequence(progress);
    if (sequence === null)
      return refused("invalid", "progress needs finite value and positive max");
    const detected = environment();
    const { mosh, multiplexer, terminal } = detected;
    if (mosh.value || multiplexer.value === "screen" || !showsProgress(detected)) {
      return refused("unsupported", `the ${terminal.value} terminal is not known to show progress`);
    }
    if (progress === null && !shown) return SET;
    const before = shown;
    setShown(progress !== null);
    const outcome = await writeSequence(bridge, bytes(sequence), { kind: "progress", from: 0 });
    if (outcome.written) return SET;
    // A refused write changed nothing: progress never shown needs no removal, and shown progress
    // still has to be removed.
    setShown(before);
    return refused(outcome.available ? "failed" : "unavailable", outcome.message);
  };
  const restore = async (): Promise<void> => {
    if (!shown) return;
    // A write that waits for the loan to end is dropped when the app closes during it.
    if (bridge.gate?.lent === true) {
      setShown(false);
      atExit();
      return;
    }
    await terminalProgress(null);
  };
  return { terminalProgress, restore };
}
