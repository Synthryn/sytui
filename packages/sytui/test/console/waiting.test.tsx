import { describe, expect, it } from "vitest";
import type { InputRecord } from "../../src/console/schema.ts";
import { createTimingSource } from "../../src/console/timing.ts";
import { inputIn, timedApp } from "./timed-app.ts";

const QUERY = { kind: "frames", limit: 120 } as const;
const ARROW = "\u001b[A";

describe("input that waits", () => {
  it("is counted in the engine's queue, without a word of it", async () => {
    const app = await timedApp(<p>page</p>);
    const session = app.view.session();
    session?.feedInput(Buffer.from(`hunter2${ARROW}${ARROW}`));

    const answer = app.timing.read(QUERY);
    expect(inputIn(answer).waitingEvents).toBe(3);
    expect(JSON.stringify(answer)).not.toMatch(/hunter2|up|\[A/iu);
    expect(inputIn(await app.settled())).toMatchObject({ waitingEvents: 0, oldestMs: null });
  });

  it("includes the key being handled, with its age", async () => {
    let late = 0;
    const seen: InputRecord[] = [];
    const timing = createTimingSource({ now: () => performance.now() + late });
    const press = (): void => {
      late = 5000;
      seen.push(inputIn(timing.read(QUERY)));
    };
    const app = await timedApp(<button onClick={press}>page</button>, null, timing);
    await app.type("\r");

    expect(seen).toHaveLength(1);
    expect(seen[0]?.waitingEvents).toBe(1);
    expect(seen[0]?.oldestMs).toBeGreaterThanOrEqual(5000);
    expect(inputIn(await app.settled())).toMatchObject({ waitingEvents: 0, oldestMs: null });
  });

  it("counts what is typed while a key is handled, and nothing once the app caught up", async () => {
    let seen: InputRecord | null = null;
    const timing = createTimingSource({ stdin: () => ({ readableLength: 5 }) });
    const app = await timedApp(
      <button
        onClick={() => {
          for (const typed of ["first", "hunter2", "sesame"]) app.input.emit("data", typed);
          seen ??= inputIn(timing.read(QUERY));
        }}
      >
        page
      </button>,
      null,
      timing,
    );
    await app.type("\r");

    // What Node still holds counts too.
    expect(seen).toMatchObject({ waitingBytes: 5 + 18, held: false });
    expect(JSON.stringify(seen)).not.toMatch(/first|hunter2|sesame/u);
    expect(inputIn(await app.settled())).toMatchObject({ waitingBytes: 5, oldestMs: null });
  });

  it("says how long the oldest waits, and that the terminal is not read on", async () => {
    const app = await timedApp(<p>page</p>);
    const timing = createTimingSource({ now: () => 900 });
    timing.attach({ ...app.view, waitingInput: () => ({ bytes: 7, since: 400, held: true }) });
    expect(inputIn(timing.read(QUERY))).toMatchObject({
      waitingBytes: 7,
      oldestMs: 500,
      held: true,
    });
  });

  it("is null where nothing can tell, not zero", () => {
    expect(inputIn(createTimingSource().read(QUERY))).toMatchObject({
      waitingBytes: null,
      waitingEvents: null,
      oldestMs: null,
    });
  });
});
