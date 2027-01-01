import type { ReactNode } from "react";
import { createAppServices } from "../../src/app-services.ts";
import type { ConsoleCommand } from "../../src/console/commands-arguments.ts";
import { openAppConsole } from "../../src/console/start.ts";
import { createDirectAppAssembly } from "../../src/direct-app-assembly.ts";
import type { SytuiApp } from "../../src/facade-types.ts";
import { createSourceApp } from "../../src/host-app.ts";
import { InlineBridge } from "../../src/inline-bridge.ts";
import { observeRejection } from "../../src/runtime/promise-observation.ts";
import { isRecord } from "../../src/runtime/guards.ts";
import { settle } from "../../src/settled.ts";
import { TestInputStream, TestOutputStream } from "../../src/testing-streams.ts";
import { command, fakeClock, scratchPlace } from "./start-support.ts";

export interface ConsoledApp {
  readonly type: (bytes: string) => Promise<void>;
  /** What a command prints, one parsed line each. */
  readonly ask: (name: ConsoleCommand, ...flags: string[]) => Promise<readonly Answer[]>;
}

export type Answer = Readonly<Record<string, unknown>>;

const open = new Set<() => Promise<void>>();

export async function closeConsoled(): Promise<void> {
  for (const close of open) await close();
  open.clear();
}

/** A real app with its real console, as `run()` gives it one, and a folder of its own. */
export async function consoled(element: ReactNode): Promise<ConsoledApp> {
  const clock = fakeClock();
  const place = scratchPlace();
  const input = new TestInputStream(80, 24);
  const output = new TestOutputStream(80, 24);
  const appConsole = await openAppConsole("demo", { place, clock });
  if (appConsole === null) throw new Error("the console did not open");
  const assembly = createDirectAppAssembly({
    profile: appConsole.profile(null),
    app: createAppServices({
      exit: () => undefined,
      started: () => app,
      notifications: () => ({ route: "auto", bell: true }),
      inline: new InlineBridge(),
    }),
  });
  await assembly.ready;
  assembly.render(element);
  const app: SytuiApp<null> = createSourceApp({
    advanced: {
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      input,
      output,
    },
    actions: assembly.actionRegistry,
    styleEnvironment: { colorDepth: "truecolor", mouse: true, ascii: false },
    source: assembly.source,
    console: appConsole,
  });
  const running = app.run();
  observeRejection(running);
  appConsole.started(app);
  await app.start();
  await settle(app);
  open.add(async () => {
    assembly.unmount();
    await app.close();
    await running;
    appConsole.close();
    place.remove();
  });
  return {
    type: async (bytes) => {
      input.feed(bytes);
      await settle(app);
    },
    ask: async (name, ...flags) => {
      // What is printed waits for the next frame or a moment, in case a password is in it.
      clock.pass(1000);
      const { out } = await command(place, clock, name, "--json", ...flags);
      return out
        .split("\n")
        .filter((line) => line !== "")
        .map((line): Answer => {
          const answer: unknown = JSON.parse(line);
          if (!isRecord(answer)) throw new TypeError(`no record: ${line}`);
          return answer;
        });
    },
  };
}
