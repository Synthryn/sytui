/**
 * Property: applying only what the app writes, frame after frame, leaves a terminal showing the
 * same cells and cursor as one full repaint of the current state. The Kitty graphics route needs a
 * terminal and is covered by render-diff-kitty-pty.test.mjs.
 */
/* oxlint-disable typescript/unbound-method, typescript/no-this-alias -- the streams are spied on at their prototype to capture what the app writes and reads */
import { describe, expect, it, vi } from "vitest";
import type * as Reconciler from "../src/native-facade-reconciler.ts";
import { render } from "../src/testing.ts";
import { TestInputStream, TestOutputStream } from "../src/testing-streams.ts";
import { sequence, toReact } from "./support/render-property/generator.mjs";
import { Model, compare } from "./support/render-property/model.mjs";

const lab = vi.hoisted(() => ({ repaint: (): void => undefined }));

// Forcing a full repaint is not public API, so it is reached here.
vi.mock("../src/native-facade-reconciler.ts", async (original) => {
  const actual = await original<typeof Reconciler>();
  return {
    ...actual,
    createNativeFacadeReconciler: (
      ...args: Parameters<typeof actual.createNativeFacadeReconciler>
    ) => {
      const reconciler = actual.createNativeFacadeReconciler(...args);
      lab.repaint = reconciler.forceNativeFullFrame;
      return reconciler;
    },
  };
});
const SEEDS = Number(process.env["SYTUI_RENDER_PROPERTY_SEEDS"] ?? 200);
async function runSequence(seed: number) {
  const seq = sequence(seed, { components: true, input: true, steps: 8 });
  let [columns, rows] = seq.size;
  let input: TestInputStream | undefined;
  let chunks: Buffer[] = [];
  const write = TestOutputStream.prototype.write;
  const writes = vi.spyOn(TestOutputStream.prototype, "write").mockImplementation(function (
    this: TestOutputStream,
    ...args
  ) {
    const [data]: unknown[] = args;
    chunks.push(data instanceof Uint8Array ? Buffer.from(data) : Buffer.from(String(data)));
    return Reflect.apply(write, this, args);
  });
  const raw = vi.spyOn(TestInputStream.prototype, "setRawMode").mockImplementation(function (
    this: TestInputStream,
    enabled,
  ) {
    input = this;
    this.isRaw = enabled;
    return this;
  });
  const take = (): Buffer => {
    const bytes = Buffer.concat(chunks);
    chunks = [];
    return bytes;
  };
  const incremental = new Model(columns, rows);
  const app = await render(toReact(seq.steps[0].tree), { columns, rows });
  try {
    const settle = () => app.user.advanceTime(16);
    await settle();
    await incremental.feed(take());
    for (const step of seq.steps.slice(1)) {
      if (step.op === "tree") await app.rerender(toReact(step.tree));
      else if (step.op === "resize") {
        [columns, rows] = step.size;
        incremental.resize(columns, rows);
        await app.user.resize(columns, rows);
      } else if (step.op === "key") input?.feed(step.key);
      else {
        const at = `${Math.min(step.at[0], columns - 1) + 1};${Math.min(step.at[1], rows - 1) + 1}`;
        if (step.op === "click") input?.feed(`\x1b[<0;${at}M\x1b[<0;${at}m`);
        else input?.feed(`\x1b[<${step.dy > 0 ? 65 : 64};${at}M`.repeat(Math.abs(step.dy)));
      }
      await settle();
      await incremental.feed(take());
    }
    lab.repaint();
    // A repaint is only marked; the resize event, at an unchanged size, asks for the frame.
    await app.user.resize(columns, rows);
    await settle();
    const bytes = take();
    expect(bytes.includes("\x1b[2J"), `seed ${seed}: no full repaint`).toBe(true);
    const full = new Model(columns, rows);
    await full.feed(bytes);
    return compare(incremental, full);
  } finally {
    await app.unmount();
    writes.mockRestore();
    raw.mockRestore();
  }
}

/** Every seed in the batch runs, so one report names all that fail. */
async function failingSeeds(first: number, last: number): Promise<string[]> {
  const failures: string[] = [];
  for (let seed = first; seed <= last; seed += 1) {
    const failure = await runSequence(seed).then(
      (differences) => differences.length > 0 && JSON.stringify(differences.slice(0, 3)),
      (cause: unknown) => String(cause).slice(0, 300),
    );
    if (failure !== false) failures.push(`${seed}: ${failure}`);
  }
  return failures;
}

const BATCH = 200;
const batches = Array.from({ length: Math.ceil(SEEDS / BATCH) }, (_, index) => ({
  first: index * BATCH + 1,
  last: Math.min(SEEDS, (index + 1) * BATCH),
}));

describe("cell route", () => {
  it.each(batches)(
    "shows after incremental writes what a full repaint shows, seeds $first to $last",
    async ({ first, last }) => {
      expect(await failingSeeds(first, last)).toEqual([]);
    },
  );
});
