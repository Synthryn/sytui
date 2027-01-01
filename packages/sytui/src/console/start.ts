import { existsSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { consoleOutput } from "../core/console-output.ts";
import { logEvent } from "../core/logging.ts";
import { resolveProfile } from "../profile/index.ts";
import { fireAndReport } from "../runtime/promise-observation.ts";
import { safeErrorName } from "../runtime/text.ts";
import { unreachable } from "../runtime/unreachable.ts";
import { ConsoleCapture } from "./capture.ts";
import { cleanFolder, consolePlace, openEndpoint, type ConsolePlace } from "./folder.ts";
import { ConsoleLog, quietly } from "./log.ts";
import { REAL_CLOCK, type ConsoleClock } from "./log-clock.ts";
import { cleanText } from "./log-text.ts";
import { createPageSource } from "./page.ts";
import { withOverlay } from "./overlay.ts";
import type { AppConsole } from "./port.ts";
import {
  CONSOLE_VERSION,
  type AnswerRecord,
  type AppRecord,
  type ConsoleRequest,
} from "./schema.ts";
import { ConsoleServer } from "./server.ts";
import type { PageSource, TimingSource } from "./sources.ts";
import { createTimingSource } from "./timing.ts";

/** What a console is made of; a test puts its own in place. */
export interface ConsoleParts {
  readonly place?: ConsolePlace;
  readonly clock?: ConsoleClock;
  readonly page?: PageSource;
  readonly timing?: TimingSource;
}

/** `console` and the two streams belong to the process, so a second app has none. */
let opened = false;

/** Null where no console can be had; the app runs the same without one. */
export async function openAppConsole(
  name: string | undefined,
  parts: ConsoleParts = {},
): Promise<AppConsole | null> {
  if (opened) return null;
  opened = true;
  try {
    return await open(name, parts);
  } catch (cause: unknown) {
    opened = false;
    tellUnavailable(cause);
    return null;
  }
}

function tellUnavailable(cause: unknown): void {
  const reason = cause instanceof Error ? cause.message : String(cause);
  quietly(() => void logEvent("warn", "sytui.console.unavailable", { reason }));
}

async function open(name: string | undefined, parts: ConsoleParts): Promise<AppConsole> {
  const clock = parts.clock ?? REAL_CLOCK;
  const overlay = withOverlay(parts.page ?? createPageSource());
  const { page } = overlay;
  const timing = parts.timing ?? createTimingSource();
  const plainProfile = resolveProfile(true, undefined);
  if (plainProfile === null) throw new TypeError("profiling is off");
  const place = parts.place ?? consolePlace();
  const app = describeApp(name, clock);
  const log = new ConsoleLog(clock, () => page.maskedValues());
  const server = new ConsoleServer(
    {
      hello: () => ({
        v: CONSOLE_VERSION,
        type: "hello",
        app: app.app,
        pid: app.pid,
        started: app.started,
        ...page.surface(),
      }),
      read: (request) => read(request, log, page, timing),
      whenReadable: (ready) => log.whenReadable(ready),
      follow: (query, listener) => log.follow(query, listener),
    },
    clock,
  );
  const endpoint = await openEndpoint(place, app, server.welcome);
  const capture = new ConsoleCapture(log);
  consoleOutput.current = capture;
  const guarded = failSafe();
  let closed = false;
  // What dead apps left is removed beside the start, which does not wait for it.
  fireAndReport(cleanFolder(place), () => undefined);
  const close = (): void => {
    if (closed) return;
    closed = true;
    guarded(() => capture.close());
    consoleOutput.current = null;
    guarded(() => log.close());
    // Apart from the log, whose end still asks for it and can fail.
    guarded(() => page.dropMasked());
    guarded(() => server.close());
    guarded(() => endpoint.close());
    guarded(() => timing.close());
    opened = false;
  };
  endpoint.ready.catch((cause: unknown) => {
    close();
    tellUnavailable(cause);
  });
  return {
    profile: (own) => {
      try {
        return overlay.profile(timing.profile(own));
      } catch {
        return own ?? plainProfile;
      }
    },
    attach: (view) => {
      guarded(() => page.attach(view));
      guarded(() => timing.attach(view));
      // What is pasted before the first frame counts too.
      if (!closed) guarded(() => page.keepMasked());
    },
    started: (running) => guarded(() => page.started(running)),
    committed: (commit) => {
      guarded(() => page.committed(commit));
      guarded(() => timing.committed(commit));
      // The app can outlive its console, which then keeps nothing of a field any more.
      if (closed) return;
      // After the page, which then knows what the fields of this frame hold.
      guarded(() => capture.committed());
      guarded(() => log.committed());
      // Last: until here it was what the frame before held, which the text above can have.
      guarded(() => page.keepMasked());
    },
    resized: (columns, rows) => guarded(() => timing.resized(columns, rows)),
    close,
  };
}

/** Runs the console's part of an app's work; the first failure is told once, and none goes on. */
function failSafe(): (work: () => void) => void {
  let told = false;
  return (work) => {
    try {
      work();
    } catch (cause: unknown) {
      if (told) return;
      told = true;
      // The name alone: a message could hold what a field holds.
      quietly(() => void logEvent("warn", "sytui.console.failed", { error: safeErrorName(cause) }));
    }
  };
}

function read(
  request: ConsoleRequest,
  log: ConsoleLog,
  page: PageSource,
  timing: TimingSource,
): Iterable<AnswerRecord> {
  switch (request.kind) {
    case "console":
      return log.read(request);
    case "elements":
      return page.elements(request);
    case "screen": {
      const screen = page.screen(request);
      return screen === null ? [] : [screen];
    }
    case "frames":
      return timing.read(request);
    default:
      return unreachable(request);
  }
}

function describeApp(name: string | undefined, clock: ConsoleClock): AppRecord {
  const folder = process.cwd();
  // Only what Node made an absolute path is the script: after `node -e` a secret can stand here.
  const script = process.argv[1];
  const command = [
    basename(process.execPath),
    ...(script !== undefined && isAbsolute(script) && existsSync(script) ? [script] : []),
  ].join(" ");
  return {
    v: CONSOLE_VERSION,
    type: "app",
    app: cleanText(name ?? basename(folder), []),
    pid: process.pid,
    folder: cleanText(folder, []),
    command: cleanText(command, []),
    started: clock.now().toISOString(),
  };
}
