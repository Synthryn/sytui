import { writeSync } from "node:fs";
import type {
  SytuiEnvironment,
  SytuiProgress,
  SytuiTerminalProgress,
  SytuiTerminalProgressReceipt,
} from "../capabilities.ts";
import { passthroughFor, wrapForMultiplexer } from "./sequences.ts";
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

function showsProgress({ terminal, evidence }: SytuiEnvironment): boolean {
  if (terminal.value === "ghostty" || terminal.value === "windows-terminal") return true;
  if (terminal.value !== "iterm") return false;
  // iTerm2 draws it from 3.6; older versions show a notification instead.
  const [major = 0, minor = 0] = (evidence.variables["TERM_PROGRAM_VERSION"] ?? "")
    .split(".")
    .map(Number);
  return major > 3 || (major === 3 && minor >= 6);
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
    const outcome = await writeSequence(bridge, bytes(sequence));
    if (outcome.written) return SET;
    // Nothing to remove from a terminal that never showed it.
    if (progress !== null) setShown(before);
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
