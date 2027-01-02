import { writeSync } from "node:fs";
import {
  LEAVE_ALTERNATE_SCREEN,
  releaseHeldOutput,
  RESET_CHANGES,
  RESTORE_MODES,
  sessionChanges,
  terminalLent,
} from "./host/held-output.ts";
import { restoreNativeConsole } from "./host/native-loader.ts";
import { disposeNativeSessionWithRetry } from "./host/native-session-dispose.ts";

/**
 * Frames are written by a worker that `process.exit()` does not wait for: a restore written at
 * once can be followed by the rest of a frame.
 */
const FRAME_SETTLE_MS = 100;
const DISPOSE_WINDOW_MS = 1_000;

/**
 * Restore the process terminal if the process ends while an app still holds it, for example when
 * application code calls `process.exit()`. Only synchronous work runs in an `exit` listener. The
 * returned function drops the guard; call it once the app has closed.
 *
 * `ownedSession` returns the session that draws on this terminal, once there is one. Closing it
 * waits for the answers the terminal still owes, which would otherwise be typed into the shell.
 * `output` is the stream the app draws on.
 */
export function guardTerminalUntilExit(
  alternateScreen: boolean,
  ownedSession: () => { dispose(): void } | null = () => null,
  output: object = process.stdout,
): () => void {
  const restore = (): void => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, FRAME_SETTLE_MS);
    // A lent terminal already has its modes back, and belongs to whoever has it.
    if (!terminalLent(output)) {
      // Before the session closes: some modes are kept per screen, and closing leaves this one.
      writeRestore(RESTORE_MODES);
      // The session leaves the screen it entered. Leaving a screen that was never entered would
      // move the cursor of an inline app.
      const session = ownedSession();
      if (session === null || !closeSession(session)) {
        // First the settings' own values, then those that were there before.
        if (session !== null) writeRestore(`${RESET_CHANGES}${sessionChanges()}`);
        if (alternateScreen) writeRestore(LEAVE_ALTERNATE_SCREEN);
      }
    }
    // After the bytes: the console needs its changed modes to read them.
    try {
      restoreNativeConsole();
    } catch (cause: unknown) {
      try {
        writeSync(2, `sytui: the console was not restored: ${String(cause)}\n`);
      } catch {
        // Nowhere left to report it; a throw here would skip the other exit listeners.
      }
    }
    // Last: it also prints a failed console restore, which went to the held stderr.
    releaseHeldOutput();
  };
  process.on("exit", restore);
  return () => {
    process.removeListener("exit", restore);
  };
}

function writeRestore(bytes: string): void {
  try {
    writeSync(1, bytes);
  } catch {
    // The terminal is gone, and the process is ending.
  }
}

/** Whether the session gave the terminal back. */
function closeSession(session: { dispose(): void }): boolean {
  try {
    disposeNativeSessionWithRetry(session, DISPOSE_WINDOW_MS);
    return true;
  } catch {
    // The restore written here is what is left; a throw would skip the other exit listeners.
    return false;
  }
}
