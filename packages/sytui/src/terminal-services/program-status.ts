import type { SytuiEnvironment, SytuiProgramStatusSupport } from "../capabilities.ts";
import type { TerminalReplyRecord } from "../react/index.ts";
import { withTimeout } from "./clipboard-read.ts";
import { writeSequence, type SequenceSessionSource } from "./send.ts";

/** `OSC 7501 ; ?`; a terminal that keeps program status answers with `?` first. */
const PROGRAM_STATUS_QUERY = new TextEncoder().encode("\x1b]7501;?\x1b\\");
const ANSWER_TIMEOUT_MS = 750;

const ACCEPTORS = new WeakMap<SytuiProgramStatusSupport, () => void>();

/** Without a physical native terminal nothing can answer. */
export const UNAVAILABLE_PROGRAM_STATUS_SUPPORT: SytuiProgramStatusSupport = () =>
  Promise.resolve(false);

export function nativeProgramStatusSupport(
  bridge: SequenceSessionSource,
  environment: () => SytuiEnvironment,
): SytuiProgramStatusSupport {
  const answer = Promise.withResolvers<boolean>();
  let asked: Promise<boolean> | null = null;

  const ask = async (): Promise<boolean> => {
    // Never wrapped for tmux: a version that keeps status answers for itself.
    const written = await writeSequence(bridge, PROGRAM_STATUS_QUERY);
    if (!written.written) {
      asked = null;
      return false;
    }
    return withTimeout(answer.promise, ANSWER_TIMEOUT_MS, false);
  };
  const support: SytuiProgramStatusSupport = () => {
    const { mosh, multiplexer } = environment();
    if (mosh.value || multiplexer.value === "screen") return Promise.resolve(false);
    asked ??= ask();
    return asked;
  };
  ACCEPTORS.set(support, () => {
    answer.resolve(true);
    // An answer after the timeout still counts for the next call.
    asked = answer.promise;
  });
  return support;
}

/** Offer a terminal reply to the status query of a running app; true when it was the answer. */
export function acceptProgramStatusReply(
  support: SytuiProgramStatusSupport,
  reply: TerminalReplyRecord,
): boolean {
  // The answer may go on to list what the terminal accepts: `?:states=idle,working:kinds=question`.
  const answers = reply.payload.split(":", 1)[0]?.trim() === "?";
  if (reply.kind !== "osc" || reply.command !== "7501" || !answers) return false;
  const accept = ACCEPTORS.get(support);
  accept?.();
  return accept !== undefined;
}
