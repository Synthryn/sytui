/** @jsxImportSource @synthryn/sytui */
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDirectAppAssembly } from "../src/direct-app-assembly.ts";
import { createHostedApp } from "../src/react-app.ts";
import { FrameProfiler, profileEvents, resolveProfile } from "../src/profile/index.ts";
import type { DirectInputHooks } from "../src/direct-event-types.ts";
import {
  appOptions,
  stripAnsiCsi,
  TestInput,
  TestOutput,
  waitForFrames,
  waitForInput,
} from "./public-facade-fixtures.ts";
import { rootReads } from "../src/react/direct/fiber-timings.ts";
import { omitUndefined } from "../src/runtime/optional.ts";

const directories: string[] = [];

function profileFile(): string {
  const directory = mkdtempSync(join(tmpdir(), "sytui-profile-"));
  directories.push(directory);
  return join(directory, "profile.jsonl");
}

type LogRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is LogRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function records(path: string): LogRecord[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter((line) => line !== "")
    .map((line): LogRecord => {
      const parsed: unknown = JSON.parse(line);
      if (!isRecord(parsed)) throw new TypeError(`profile line is not an object: ${line}`);
      return parsed;
    });
}

const isKeyedChange = (record: LogRecord): boolean =>
  record["trigger"] === "key" && record["ops"] !== 0;

interface TopComponent {
  readonly name: unknown;
  readonly self_ms: unknown;
}

function firstTopComponent(warning: LogRecord | undefined): TopComponent | undefined {
  const top = warning?.["top_components"];
  if (!Array.isArray(top)) return undefined;
  const first: unknown = top[0];
  return isRecord(first) ? { name: first["name"], self_ms: first["self_ms"] } : undefined;
}

function requireProfile(
  ...args: Parameters<typeof resolveProfile>
): NonNullable<ReturnType<typeof resolveProfile>> {
  const resolved = resolveProfile(...args);
  if (resolved === null) throw new Error("profile did not resolve");
  return resolved;
}

type CompletionReceipt = NonNullable<
  Parameters<FrameProfiler["attachSession"]>[0]["completionReceipt"]
>;

type KeyEvent = Extract<Parameters<DirectInputHooks["preRouteEvent"]>[0], { readonly kind: "key" }>;

function keyEvent(key: string, modifiers: KeyEvent["modifiers"]): KeyEvent {
  return {
    kind: "key",
    sequence: 1n,
    target: null,
    token: null,
    key,
    text: null,
    modifiers,
    modifierBits: 0,
    phase: "press",
  };
}

function Counter(): ReactElement {
  const [count, setCount] = useState(0);
  return createElement(
    "view",
    { onPress: () => setCount(count + 1), className: "p-1" },
    createElement("text", null, `count ${count}`),
  );
}

function Slow(): ReactElement {
  const [count, setCount] = useState(0);
  const until = performance.now() + 25;
  while (performance.now() < until);
  return createElement(
    "view",
    { onPress: () => setCount(count + 1) },
    createElement("text", null, `slow ${count}`),
  );
}

function stubHooks(): DirectInputHooks {
  return {
    acceptCommit: () => undefined,
    announceLayouts: () => undefined,
    preRouteEvent: () => false,
    preRouteRecord: () => false,
    capturesInterrupt: () => false,
    pressReceiver: () => null,
    preRouteKey: () => false,
    watchSuspendKey: () => undefined,
    revealByText: () => undefined,
    keyboardContext: (published) => published,
    focusedNode: (published) => published,
    postRouteKey: () => undefined,
    postRouteEvent: () => undefined,
    postRouteRecord: () => undefined,
    syncFocus: () => undefined,
    cancelPointers: () => undefined,
    releasePointers: () => undefined,
    focusAhead: () => undefined,
    blurCovered: () => undefined,
    takeScroll: () => undefined,
    returnScroll: () => undefined,
    pressKeepsText: () => false,
    selectableBoxes: () => [],
    selectionStarted: () => undefined,
    pointerHeld: () => false,
    focusStaysPut: () => false,
    styleNodes: () => ({ hovered: null, active: null }),
  };
}

function screen(output: TestOutput): string {
  return stripAnsiCsi(new TextDecoder().decode(Uint8Array.from(output.bytes)));
}

async function run(
  element: ReactElement,
  profile: Parameters<typeof createHostedApp>[0]["profile"],
  keys: readonly string[],
): Promise<TestOutput> {
  const input = new TestInput();
  const output = new TestOutput();
  const app = createHostedApp(omitUndefined({ ...appOptions(input, output), element, profile }));
  try {
    await app.start();
    await waitForInput(input);
    for (const key of keys) {
      const frames = app.snapshot.framesWritten;
      input.emit("data", key);
      await waitForFrames(app, frames + 1);
      await app.whenIdle();
    }
  } finally {
    await app.close();
  }
  return output;
}

describe("developer profiling", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
  });

  it("writes one record per frame of a scripted session", async () => {
    const file = profileFile();
    await run(createElement(Counter), { file }, ["\r"]);
    const frames = records(file).filter((r) => r["event"] === "sytui.profile.frame");
    expect(frames.length).toBeGreaterThanOrEqual(2);
    const [first, ...rest] = frames;
    expect(first).toMatchObject({ frame: 1, trigger: "state", level: "info" });
    const keyed = rest.find(isKeyedChange);
    expect(keyed).toMatchObject({ trigger: "key", ops: 1, nodes: 1 });
    for (const field of [
      "react_commits",
      "encoded_bytes",
      "js_ms",
      "render_ms",
      "react_render_ms",
      "components_rendered",
    ]) {
      expect(typeof keyed?.[field], field).toBe("number");
    }
    const components = keyed?.["components"];
    expect(components).toHaveLength(1);
    expect(firstTopComponent({ top_components: components })).toMatchObject({ name: "Counter" });
    // The first frame mounts the whole tree.
    expect(first?.["ops"]).toBeGreaterThan(1);
  });

  it("warns about a frame over the budget and names the slow component", async () => {
    const file = profileFile();
    await run(createElement(Slow), { file, budgetMs: 5 }, ["\r"]);
    const slow = records(file).filter((r) => r["event"] === "sytui.profile.slow");
    expect(slow.length).toBeGreaterThanOrEqual(1);
    const warning = slow[0];
    expect(warning).toMatchObject({ level: "warn", budget_ms: 5 });
    const top = firstTopComponent(warning);
    expect(top?.name).toBe("Slow");
    expect(top?.self_ms).toBeGreaterThan(15);
    expect(typeof warning?.["ops"]).toBe("number");
  });

  it("toggles the overlay with its chord and consumes the key", async () => {
    const file = profileFile();
    const input = new TestInput();
    const output = new TestOutput();
    const app = createHostedApp({
      ...appOptions(input, output),
      element: createElement(Counter),
      profile: { file, overlayKey: "ctrl+shift+p" },
    });
    try {
      await app.start();
      await waitForInput(input);
      expect(screen(output)).not.toContain("fps");
      let frames = app.snapshot.framesWritten;
      input.emit("data", "\u001b[112;6u");
      await waitForFrames(app, frames + 1);
      await app.whenIdle();
      expect(screen(output)).toContain("fps");
      expect(screen(output)).toContain("count 0");
      frames = app.snapshot.framesWritten;
      const shown = output.bytes.length;
      input.emit("data", "\u001b[112;6u");
      await waitForFrames(app, frames + 1);
      await app.whenIdle();
      expect(output.bytes.length).toBeGreaterThan(shown);
      const hiding = stripAnsiCsi(
        new TextDecoder().decode(Uint8Array.from(output.bytes.slice(shown))),
      );
      expect(hiding).not.toContain("fps");
    } finally {
      await app.close();
    }
  });

  it("consumes the overlay chord before the application hooks see it", () => {
    const profiler = new FrameProfiler(
      requireProfile({ file: profileFile(), overlayKey: "ctrl+shift+p" }, undefined),
    );
    const preRouteEvent = vi.fn<() => boolean>(() => false);
    const hooks = profileEvents({ ...stubHooks(), preRouteEvent }, profiler);
    expect(hooks.preRouteEvent(keyEvent("p", ["control", "shift"]))).toBe(true);
    expect(profiler.overlay.snapshot()).toContain("fps");
    expect(preRouteEvent).not.toHaveBeenCalled();
    expect(hooks.preRouteEvent(keyEvent("p", ["control"]))).toBe(false);
    expect(preRouteEvent).toHaveBeenCalledOnce();
    profiler.overlay.dispose();
  });

  it("adds no profiler, log line or timer when disabled", async () => {
    const file = profileFile();
    vi.stubEnv("SYTUI_LOG", `trace,file=${file}`);
    vi.stubEnv("SYTUI_PROFILE", "");
    const assembly = createDirectAppAssembly({});
    expect(assembly.profiler).toBeUndefined();
    expect(assembly.source.direct?.profile).toBeUndefined();
    const timers = vi.spyOn(globalThis, "setInterval");
    await run(createElement(Counter), undefined, ["\r"]);
    expect(timers).not.toHaveBeenCalled();
    expect(records(file).filter((r) => String(r["event"]).startsWith("sytui.profile"))).toEqual([]);
  });

  it("reads SYTUI_PROFILE and lets the option override it", () => {
    expect(resolveProfile(undefined, "1")).toMatchObject({ budgetMs: 16, file: undefined });
    expect(resolveProfile(undefined, "file=/tmp/p.jsonl")?.file).toBe("/tmp/p.jsonl");
    expect(resolveProfile(undefined, "0")).toBeNull();
    expect(resolveProfile(undefined, undefined)).toBeNull();
    expect(resolveProfile(false, "1")).toBeNull();
    expect(resolveProfile({ budgetMs: 8, overlayKey: "alt+f" }, undefined)).toMatchObject({
      budgetMs: 8,
      overlayKey: { key: "f", alt: true, ctrl: false },
    });
    expect(() => resolveProfile({ budgetMs: 0 }, undefined)).toThrow(TypeError);
    expect(() => resolveProfile({ overlayKey: "hyper+x" }, undefined)).toThrow(TypeError);
  });

  it("takes React for done when its root does not tell what is pending", () => {
    expect(rootReads({ current: null }).pendingWork()).toBe(0);
    const other = { current: null, pendingLanes: 4n, suspendedLanes: null };
    expect(rootReads(other).pendingWork()).toBe(0);
  });

  it("completes a record with the native stages of its receipt and summarizes on finish", () => {
    const file = profileFile();
    const profiler = new FrameProfiler(requireProfile({ file }, undefined));
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const completionReceipt = vi.fn<CompletionReceipt>(() => ({
      applyMicros: 1000,
      styleMicros: 2000,
      layoutMicros: 3000,
      compositionMicros: 4000,
      damageMicros: 5000,
      outputMicros: 6000,
      receiptMicros: 7000,
      schedulingMicros: 8000,
      totalMicros: 36000,
      outputBytes: 1234,
      caches: {
        lines: { hits: 1, misses: 2, evictions: 3 },
        glyphs: { hits: 4, misses: 5, evictions: 6 },
        rasters: { hits: 7, misses: 8, evictions: 9 },
      },
    }));
    const enableCompletionReceipts = vi.fn<() => void>();
    profiler.attachSession({ enableCompletionReceipts, completionReceipt });
    expect(enableCompletionReceipts).toHaveBeenCalledOnce();
    profiler.handling("pointer", undefined, null);
    profiler.handled(true);
    profiler.published([{ kind: "commit", transaction: 7n }], 0);
    // Nothing is written until the native commit completes the record.
    expect(records(file)).toEqual([]);
    profiler.applied("7");
    expect(completionReceipt).toHaveBeenCalledWith("7");
    const [frame] = records(file);
    expect(frame).toMatchObject({
      event: "sytui.profile.frame",
      trigger: "pointer",
      transaction: "7",
      ops: 0,
      native: {
        apply_ms: 1,
        style_ms: 2,
        layout_ms: 3,
        composition_ms: 4,
        damage_ms: 5,
        output_ms: 6,
        receipt_ms: 7,
        scheduling_ms: 8,
        total_ms: 36,
      },
      output_bytes: 1234,
      caches: { glyphs: { hits: 4, misses: 5, evictions: 6 }, rasters: { evictions: 9 } },
    });
    expect(frame?.["total_ms"]).toEqual(expect.any(Number));
    const summary = profiler.finish();
    expect(summary.frames).toBe(1);
    expect(records(file).at(-1)).toMatchObject({
      event: "sytui.profile.summary",
      frames: 1,
      frame_p50_ms: summary.p50Ms,
    });
    expect(String(stderr.mock.calls[0]?.[0])).toContain("sytui profile: 1 frames");
  });
});
