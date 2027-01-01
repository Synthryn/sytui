import type { ReactNode } from "react";
import { createAppServices } from "../../src/app-services.ts";
import type { ConsoleAppView } from "../../src/console/port.ts";
import { createPageSource } from "../../src/console/page.ts";
import type { ElementQuery, ElementRecord } from "../../src/console/schema.ts";
import type { PageSource } from "../../src/console/sources.ts";
import { createDirectAppAssembly } from "../../src/direct-app-assembly.ts";
import type { SytuiApp } from "../../src/facade-types.ts";
import { createSourceApp } from "../../src/host-app.ts";
import type { NativeAppliedCommit } from "../../src/host/index.ts";
import { observedHeadlessNativeSession } from "../../src/native-public-bridge.ts";
import { InlineBridge } from "../../src/inline-bridge.ts";
import { resolveProfile } from "../../src/profile/index.ts";
import { observeRejection } from "../../src/runtime/promise-observation.ts";
import { settle } from "../../src/settled.ts";
import { TestInputStream, TestOutputStream } from "../../src/testing-streams.ts";

export interface WatchedApp {
  readonly page: PageSource;
  readonly view: () => ConsoleAppView;
  readonly commit: () => NativeAppliedCommit;
  readonly list: (query?: Partial<ElementQuery>) => readonly ElementRecord[];
  readonly type: (keys: string) => Promise<void>;
  readonly rerender: (element: ReactNode) => Promise<void>;
  readonly close: () => Promise<void>;
}

export const EVERYTHING: ElementQuery = {
  kind: "elements",
  id: null,
  testId: null,
  role: null,
  name: null,
  text: null,
  at: null,
  styles: false,
  limit: 500,
};

/** A real app on a headless native session with its page watched, as a console watches one. */
export async function watch(
  element: ReactNode,
  size: { readonly columns: number; readonly rows: number } = { columns: 40, rows: 12 },
): Promise<WatchedApp> {
  const input = new TestInputStream(size.columns, size.rows);
  const output = new TestOutputStream(size.columns, size.rows);
  const page = createPageSource();
  let view: ConsoleAppView | null = null;
  let last: NativeAppliedCommit | null = null;
  const assembly = createDirectAppAssembly({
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
      nativeSession: observedHeadlessNativeSession(() => undefined, false),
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
    styleEnvironment: { colorDepth: "truecolor", mouse: true },
    source: assembly.source,
    console: {
      profile: (own) => {
        const profile = own ?? resolveProfile(true, undefined);
        if (profile === null) throw new TypeError("profiling is on");
        return profile;
      },
      attach: (attached) => {
        view = attached;
        page.attach(attached);
      },
      started: (running) => page.started(running),
      committed: (commit) => {
        last = commit;
        page.committed(commit);
      },
      resized: () => undefined,
      close: () => undefined,
    },
  });
  const running = app.run();
  observeRejection(running);
  page.started(app);
  await app.start();
  await settle(app);
  return {
    page,
    view: () => {
      if (view === null) throw new Error("the app attached no view");
      return view;
    },
    commit: () => {
      if (last === null) throw new Error("the app drew nothing");
      return last;
    },
    list: (query = {}) => [...page.elements({ ...EVERYTHING, ...query })],
    type: async (keys) => {
      input.feed(keys);
      await settle(app);
    },
    rerender: async (next) => {
      assembly.render(next);
      await app.invalidate();
      await settle(app);
    },
    close: async () => {
      assembly.unmount();
      await app.close();
      await running;
    },
  };
}

const opened: WatchedApp[] = [];

/** `watch`, with the app closed by `closeApps`. */
export async function open(...args: Parameters<typeof watch>): Promise<WatchedApp> {
  const app = await watch(...args);
  opened.push(app);
  return app;
}

export async function closeApps(): Promise<void> {
  await Promise.all(opened.splice(0).map(async (app) => await app.close()));
}

/** The id of the element the engine hits at a cell; raw text belongs to the element around it. */
export function engineHit({ view }: WatchedApp, column: number, row: number): string | undefined {
  const { direct, session } = view();
  const hit = session()?.hitTest?.(column, row, null) ?? null;
  if (hit === null) return undefined;
  let instance = direct.elementOf(BigInt(hit.target.node));
  while (instance?.type.startsWith("#") === true) instance = instance.parent ?? undefined;
  return instance?.handle.node.toString(10);
}

/** How the engine drew an element: its size, and its text with the style of each piece. */
export function drawnOf(app: WatchedApp, testId: string) {
  const [element] = app.list({ testId });
  if (element === undefined) throw new Error(`no element ${testId}`);
  const { box } = element;
  const spans = app.commit().nativeFrame?.spans ?? [];
  const inside = spans.filter(({ row }) => row >= box.row && row < box.row + box.height);
  return {
    width: box.width,
    height: box.height,
    spans: inside.map(({ text, styleId, column }) => ({ text, styleId, column })),
  };
}
