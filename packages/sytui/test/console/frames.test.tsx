import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { useState, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveProfile } from "../../src/profile/index.ts";
import { framesIn, resizesIn, timedApp } from "./timed-app.ts";

const F12 = "\u001b[24~";
const PRESS = "\u001b[<0;2;1M\u001b[<0;2;1m";

let tick: () => void = () => undefined;
let keys: string[] = [];
let directory = "";

function Page(): ReactElement {
  const [presses, setPresses] = useState(0);
  const [ticks, setTicks] = useState(0);
  tick = () => setTicks((value) => value + 1);
  return (
    <button
      onClick={() => setPresses(presses + 1)}
      onKeyDown={(event) => void keys.push(event.key)}
    >
      {`${presses} presses ${ticks} ticks`}
    </button>
  );
}

function ownProfile(file: string): NonNullable<ReturnType<typeof resolveProfile>> {
  const profile = resolveProfile({ file }, undefined);
  if (profile === null) throw new Error("profiling is off");
  return profile;
}

const logged = (file: string): string => (existsSync(file) ? readFileSync(file, "utf8") : "");

describe("the frames of a running app", () => {
  beforeEach(() => {
    keys = [];
    directory = mkdtempSync(join(tmpdir(), "sytui-frames-"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(directory, { recursive: true });
  });

  it("names what each was drawn for, the one right after a resize included", async () => {
    const app = await timedApp(<Page />);
    const newest = async () => framesIn(await app.settled()).at(-1);
    expect(await newest()).toMatchObject({ frame: 1, cause: "state", columns: 20, rows: 4 });

    await app.type("\r");
    expect(await newest()).toMatchObject({ frame: 2, cause: "key", ops: 1 });
    app.resize(40, 10);
    expect(await newest()).toMatchObject({ frame: 3, cause: "resize", columns: 40, rows: 10 });
    tick();
    expect(await newest()).toMatchObject({ frame: 4, cause: "state", columns: 40, rows: 10 });
    await app.type(PRESS);
    expect(await newest()).toMatchObject({ frame: 5, cause: "pointer" });
    expect(resizesIn(await app.settled())).toMatchObject([
      { columns: 40, rows: 10, drawnFrame: 3 },
    ]);
  });

  it("blames the resize, not a key before it that changed nothing", async () => {
    const app = await timedApp(<Page />);
    await app.type("x");
    app.resize(40, 10);
    expect(framesIn(await app.settled()).map((frame) => frame.cause)).toEqual(["state", "resize"]);
  });

  it("carry what the engine measured", async () => {
    const app = await timedApp(<Page />);
    const frame = framesIn(await app.type("\r")).at(-1);
    expect(frame?.nativeMs).toBeGreaterThan(0);
    expect(frame?.outputBytes).toBeGreaterThan(0);
  });

  it("are recorded in silence when only the console asked, and f12 stays the app's", async () => {
    const file = join(directory, "log.jsonl");
    vi.stubEnv("SYTUI_LOG", `trace,file=${file}`);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const app = await timedApp(<Page />);
    await app.type(F12);
    tick();
    expect(framesIn(await app.settled()).length).toBeGreaterThanOrEqual(2);
    await app.close();
    app.finish();

    expect(keys).toEqual(["F12"]);
    expect(Buffer.from(app.output.bytes).toString()).not.toContain("fps");
    expect(logged(file)).not.toContain("sytui.profile");
    expect(stderr).not.toHaveBeenCalled();
  });

  it("leave the app's own profile as it was, with the resize named there too", async () => {
    const file = join(directory, "own.jsonl");
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const app = await timedApp(<Page />, ownProfile(file));
    app.resize(40, 10);
    await app.settled();
    await app.type(F12);
    expect(framesIn(await app.settled()).length).toBeGreaterThanOrEqual(3);
    await app.close();
    app.finish();

    expect(keys).toEqual([]);
    expect(Buffer.from(app.output.bytes).toString()).toContain("fps");
    const log = logged(file);
    expect(log).toMatch(/"sytui\.profile\.frame","frame":2,.*"trigger":"resize"/u);
    expect(log).toContain("sytui.profile.summary");
    expect(String(stderr.mock.calls[0]?.[0])).toContain("sytui profile: ");
  });
});
