import { resolveProfile, type FrameObserver } from "../profile/index.ts";
import { idOf, isPageElement, type Instance } from "./elements-tree.ts";
import { FrameRecorder } from "./frames.ts";
import type { ConsoleAppView } from "./port.ts";
import type { TimingSource } from "./sources.ts";
import { WaitingInput } from "./waiting.ts";

export interface TimingClocks {
  /** For the times in records. */
  readonly wall?: () => Date;
  /** The clock the profiler and the input host measure with. */
  readonly now?: () => number;
  readonly stdin?: () => { readonly readableLength: number };
}

const nothing = (): null => null;

export function createTimingSource({
  wall = () => new Date(),
  now = () => performance.now(),
  stdin = () => process.stdin,
}: TimingClocks = {}): TimingSource {
  let session: ConsoleAppView["session"] = nothing;
  let unread: ConsoleAppView["waitingInput"] = nothing;
  let view: ConsoleAppView | null = null;
  const current: ConsoleAppView["session"] = () => session();
  const frames = new FrameRecorder(current, wall, () => view);
  const waiting = new WaitingInput(current, () => unread(), stdin, wall, now);
  const observer: FrameObserver = {
    published: (frame) => frames.published(frame),
    applied: (transaction, at) => frames.applied(transaction, at),
    targetOf: (node) => {
      let at: Instance | null = view?.direct.elementOf(node) ?? null;
      // Raw text takes the pointer too and belongs to the element around it.
      while (at !== null && !isPageElement(at)) at = at.parent;
      return at === null ? null : idOf(at);
    },
    handling: (since) => waiting.handling(since),
    handled: () => waiting.handled(),
  };
  return {
    profile: (own) => {
      if (own !== null) return { ...own, observer, now };
      const profile = resolveProfile(true, undefined);
      if (profile === null) throw new TypeError("profiling is on");
      return { ...profile, observer, observedOnly: true, now };
    },
    attach: (attached) => {
      view = attached;
      session = attached.session;
      unread = attached.waitingInput;
    },
    committed: (commit) => frames.committed(commit),
    resized: (columns, rows) => frames.resized(columns, rows),
    read: ({ limit }) => [...frames.read(limit), waiting.read()],
    close: () => {
      view = null;
      session = nothing;
      unread = nothing;
    },
  };
}
