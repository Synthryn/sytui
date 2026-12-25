// Scene server of the Kitty-route probe. It owns the PTY it was spawned in as a real application
// would (native-owned output, so the terminal's Kitty graphics replies select the pixel route) and
// mounts one probe scene per command. Commands arrive as JSON lines on a socket, because stdin is
// the terminal; each is acknowledged in-band with an OSC marker written after the frame settled,
// so the peer knows every byte of that frame precedes the marker.
import assert from "node:assert/strict";
import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createElement as h, useSyncExternalStore, type ReactElement } from "react";
import { createDirectAppAssembly } from "../../../src/direct-app-assembly.ts";
import type { SytuiApp } from "../../../src/facade-types.ts";
import { createSourceApp } from "../../../src/host-app.ts";
import { rememberDigestsIn } from "../../../src/host/native-digest-memo.ts";
import { inventory } from "./inventory.ts";
import { GRAPHICS_UNPROVEN } from "./kitty-terminal.mjs";
import { motionScene, WIGGLE_THEME } from "./motion-scene.ts";
import { recipe, type Environment } from "./recipes.ts";

/** The key the peer types after scripted input: once it arrives, the input before it was handled. */
const SENTINEL_KEY = "F12";
const SETTLE_TURNS = 3;
const SETTLE_LIMIT = 64;
/** Far longer than the application waits for all graphics replies together, which takes milliseconds. */
const PROOF_MS = 10_000;

interface Scene {
  readonly row: number;
  readonly classes: string;
  readonly on: boolean;
  /** Draw the motion scene instead of the row's recipe. */
  readonly motion: boolean;
}
interface Mounted {
  readonly app: SytuiApp<null>;
  readonly running: Promise<unknown>;
  readonly unmount: () => void;
  show: (scene: Scene) => void;
}

let mounted: Mounted | null = null;
let sentinels = 0;
/** Terminal reads that carried scripted input, and how many of them a `routed` command has seen. */
let reads = 0;
let readsSeen = 0;

function sceneElement(scene: Scene): ReactElement {
  if (scene.motion) return motionScene(scene.classes);
  const row = inventory[scene.row];
  assert.ok(row !== undefined, `unknown inventory row ${String(scene.row)}`);
  return recipe(row).scene(scene.classes, scene.on);
}

/** Same rule as `@synthryn/sytui/testing`: no frame written for a few event-loop turns. */
async function settle(app: SytuiApp<null>): Promise<void> {
  let written = app.snapshot.framesWritten;
  let quiet = 0;
  for (let turn = 0; turn < SETTLE_LIMIT && quiet < SETTLE_TURNS; turn += 1) {
    await nextTurn();
    await app.whenIdle();
    const now = app.snapshot.framesWritten;
    quiet = now === written ? quiet + 1 : 0;
    written = now;
  }
}

/**
 * Make the terminal show the application's present state. A focus or pointer change is painted
 * by a frame of its own that being idle does not wait for, so the frame is published again.
 */
async function present(app: SytuiApp<null>): Promise<void> {
  await settle(app);
  await app.invalidate();
  await settle(app);
}

/** No deadline of its own: the peer that sent the command bounds the wait. */
async function until(condition: () => boolean): Promise<void> {
  while (!condition()) await nextTurn();
}

async function mount(scene: Scene, environment: Environment | null): Promise<Mounted> {
  let current = scene;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const Root = (): ReactElement => sceneElement(useSyncExternalStore(subscribe, () => current));
  const assembly = createDirectAppAssembly(
    scene.motion ? { tailwind: { theme: WIGGLE_THEME } } : {},
  );
  await assembly.ready;
  const app = createSourceApp({
    ...(environment === null ? {} : { render: { styleEnvironment: environment } }),
    interactionOptions: {
      onKey: (event) => {
        if (event.key !== SENTINEL_KEY) return false;
        sentinels += 1;
        return true;
      },
    },
    advanced: {
      externalOutputMode: "passthrough",
      onRead: ({ events }) => {
        const scripted = events.some(
          (event) =>
            event.type === "mouse" ||
            event.type === "text" ||
            (event.type === "key" && event.key !== SENTINEL_KEY),
        );
        if (scripted) reads += 1;
      },
    },
    actions: assembly.actionRegistry,
    source: assembly.source,
  });
  // The session selects its presentation while starting: a tree committed before that is refused.
  try {
    await app.start();
  } catch (cause: unknown) {
    assembly.unmount();
    await app.close().catch(() => undefined);
    throw cause;
  }
  assembly.render(h(Root));
  const running = app.run();
  let ended: string | null = null;
  const watch = async (): Promise<void> => {
    try {
      ended = `ended: ${JSON.stringify(await running)}`;
    } catch (cause: unknown) {
      ended = `failed: ${cause instanceof Error ? (cause.stack ?? cause.message) : String(cause)}`;
    }
  };
  void watch();
  const alive = (): void => assert.equal(ended, null, "the application stopped while starting");
  await until(() => {
    alive();
    return app.snapshot.framesWritten > 0;
  });
  // The first frame is painted on cells; graphics follow the proof, and the scene is measured then.
  // NO_COLOR keeps the cell route, which no proof upgrades.
  const drawn = performance.now();
  const proven = (): boolean =>
    app.styleEnvironment.noColor === true || app.capabilities.supports("images");
  await until(() => {
    alive();
    return proven() || performance.now() - drawn > PROOF_MS;
  });
  if (!proven()) {
    assembly.unmount();
    await app.close();
    await running;
    throw new Error(GRAPHICS_UNPROVEN);
  }
  await present(app);
  return {
    app,
    running,
    unmount: assembly.unmount,
    show: (next) => {
      current = next;
      for (const listener of listeners) listener();
    },
  };
}

function active(): Mounted {
  assert.ok(mounted !== null, "no scene is mounted");
  return mounted;
}

function sceneOf(command: Readonly<Record<string, unknown>>): Scene {
  const { row, classes, on, motion = false } = command;
  assert.ok(typeof row === "number" && typeof classes === "string" && typeof on === "boolean");
  assert.ok(typeof motion === "boolean");
  return { row, classes, on, motion };
}

async function execute(command: Readonly<Record<string, unknown>>): Promise<void> {
  if (command.op === "mount") {
    assert.equal(mounted, null, "a scene is already mounted");
    const environment: unknown = command.environment ?? null;
    assert.ok(typeof environment === "object");
    const scene = sceneOf(command);
    mounted = await mount(scene, environment);
  } else if (command.op === "show") {
    const { app, show } = active();
    show(sceneOf(command));
    await present(app);
  } else if (command.op === "routed") {
    // A key read before the input's focus move is committed is refused: present the move first.
    await until(() => reads > readsSeen);
    readsSeen = reads;
    await present(active().app);
  } else if (command.op === "input") {
    // The peer counts the sentinels it typed: one may arrive before or after this command.
    const expected = command.sentinels;
    assert.ok(typeof expected === "number");
    await until(() => sentinels >= expected);
    await present(active().app);
  } else {
    assert.equal(command.op, "unmount");
    const { app, running, unmount } = active();
    mounted = null;
    unmount();
    await app.close();
    await running;
  }
}

const socketPath = process.env.SYTUI_TEST_PROBE_SOCKET;
assert.ok(socketPath !== undefined, "SYTUI_TEST_PROBE_SOCKET is required");
// Every scene starts an application: verify the native binary once, not for each of them.
rememberDigestsIn(`${socketPath}.digests`);
const socket = createConnection(socketPath);
socket.on("close", () => process.exit(0));
let sequence = 0;
for await (const line of createInterface({ input: socket })) {
  const command: unknown = JSON.parse(line);
  assert.ok(typeof command === "object" && command !== null);
  let failure = "";
  try {
    await execute({ ...command });
  } catch (cause: unknown) {
    failure = cause instanceof Error ? (cause.stack ?? cause.message) : String(cause);
  }
  sequence += 1;
  // Written after the frame settled, on the same terminal: the marker closes the command's output.
  process.stdout.write(
    `\u001b]9;sytui-probe:${String(sequence)}:${Buffer.from(failure).toString("base64")}\u0007`,
  );
}
