import { Activity, type ReactElement } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { DirectCommit } from "../../src/react/index.ts";
import {
  createNativeTestHarness,
  type NativeTestHarness,
} from "../support/conformance/native-harness.ts";
import { tailwindClassPolicy } from "./direct-tailwind.ts";
import { createHarness, decode, MirrorTree, type DirectHarness } from "./direct-helpers.ts";

const COLUMNS = 24;
const ROWS = 12;

interface Row {
  readonly id: number;
  readonly text: string;
}

function list(rows: readonly Row[], className?: string): ReactElement {
  return (
    <div {...(className === undefined ? {} : { className })}>
      {rows.map((row) => (
        <span key={row.id} id={row.id}>
          {row.text}
        </span>
      ))}
    </div>
  );
}

const text = (...parts: readonly string[]): string =>
  `root[view[${parts.map((part) => `text(${JSON.stringify(part)})`).join(",")}]]`;
const entry = (id: number, label: string): Row => ({ id, text: label });

let native: NativeTestHarness;
let direct: DirectHarness;
let mirror: MirrorTree;
let frame = 0;

beforeEach(() => {
  native = createNativeTestHarness({ viewport: { columns: COLUMNS, rows: ROWS } });
  direct = createHarness();
  mirror = new MirrorTree();
  frame = 0;
});

afterEach(() => {
  native.dispose();
});

/** Applies a commit to the real native engine and to the JS mirror; native rejects an invalid batch. */
async function apply(commit: DirectCommit | null): Promise<{
  readonly nodeCount: number;
  readonly output: string;
  readonly rowOf: (id: number) => number;
}> {
  if (commit === null) throw new Error("expected a commit");
  frame += 1;
  const acknowledgement = native.commit({
    bytes: commit.encoded,
    context: {
      sessionGeneration: "1",
      sceneRevision: String(commit.revision),
      rootEpoch: "1",
      columns: COLUMNS,
      rows: ROWS,
      frame: `mirror-${String(frame)}`,
      colorDepth: "ansi16",
      noColor: true,
    },
  });
  expect(acknowledgement.accepted).toBe(true);
  mirror.apply(decode(commit));
  const drain = await native.flush();
  const applied = drain.commits[0]?.applied;
  const nodeCount = drain.commits[0]?.nodeCount;
  if (applied === undefined || nodeCount === undefined) throw new Error("native did not apply");
  return {
    nodeCount,
    output: new TextDecoder().decode(drain.output),
    rowOf(id) {
      const handle = commit.handles.get(String(id));
      const placement = applied.geometry?.placements.find(
        (candidate) => candidate.node === String(handle?.node),
      );
      if (placement === undefined) throw new Error(`no native placement for id ${String(id)}`);
      return placement.rect.row;
    },
  };
}

function orderedBy(rowOf: (id: number) => number, ids: readonly number[]): number[] {
  return ids.toSorted((left, right) => rowOf(left) - rowOf(right));
}

it("keeps the native tree equal to the React tree through update, reorder, insert and delete", async () => {
  direct.root.render(list([entry(1, "alpha"), entry(2, "bravo"), entry(3, "charlie")]));
  let step = await apply(direct.take());
  expect(mirror.dump()).toBe(text("alpha", "bravo", "charlie"));
  expect(step.nodeCount).toBe(5);
  expect(step.output).toContain("alpha");
  expect(orderedBy(step.rowOf, [3, 1, 2])).toEqual([1, 2, 3]);

  direct.root.render(list([entry(1, "alpha"), entry(2, "BRAVO!"), entry(3, "charlie")]));
  const update = direct.take();
  expect(update === null ? 0 : decode(update).length).toBe(2);
  step = await apply(update);
  expect(mirror.dump()).toBe(text("alpha", "BRAVO!", "charlie"));
  expect(step.output).toContain("BRAVO!");

  direct.root.render(list([entry(3, "charlie"), entry(1, "alpha"), entry(2, "BRAVO!")]));
  step = await apply(direct.take());
  expect(mirror.dump()).toBe(text("charlie", "alpha", "BRAVO!"));
  expect(orderedBy(step.rowOf, [1, 2, 3])).toEqual([3, 1, 2]);

  direct.root.render(
    list([entry(3, "charlie"), entry(4, "delta"), entry(1, "alpha"), entry(2, "BRAVO!")]),
  );
  step = await apply(direct.take());
  expect(mirror.dump()).toBe(text("charlie", "delta", "alpha", "BRAVO!"));
  expect(orderedBy(step.rowOf, [1, 2, 3, 4])).toEqual([3, 4, 1, 2]);
  expect(step.nodeCount).toBe(6);

  direct.root.render(list([entry(5, "echo"), entry(4, "delta"), entry(6, "foxtrot")]));
  step = await apply(direct.take());
  expect(mirror.dump()).toBe(text("echo", "delta", "foxtrot"));
  expect(orderedBy(step.rowOf, [4, 5, 6])).toEqual([5, 4, 6]);
  expect(step.nodeCount).toBe(5);

  direct.root.render(null);
  step = await apply(direct.take());
  expect(step.nodeCount).toBe(1);
  step = await apply(direct.root.dispose());
  expect(step.nodeCount).toBe(0);
});

it("the native engine accepts the register and attach operations of a class string", async () => {
  const withClasses = createHarness({ classPolicy: await tailwindClassPolicy() });
  withClasses.root.render(list([entry(1, "alpha")], "p-1"));
  const classed = withClasses.take();
  const operations = decode(classed).map((op) => op.kind);
  expect(operations.filter((kind) => kind === "register-programs")).toHaveLength(1);
  expect(operations.filter((kind) => kind === "attach-programs")).toHaveLength(1);
  const step = await apply(classed);
  expect(step.nodeCount).toBe(3);
});

it("mounts the same native frame incrementally as in one commit", async () => {
  const rows = [1, 2, 3, 4].map((id) => ({ id, text: `row ${String(id)}` }));
  direct.root.render(list(rows.slice(0, 2)));
  await apply(direct.take());
  direct.root.render(list(rows));
  const incremental = await apply(direct.take());

  const fresh = createNativeTestHarness({ viewport: { columns: COLUMNS, rows: ROWS } });
  try {
    const other = createHarness();
    other.root.render(list(rows));
    const commit = other.take();
    if (commit === null) throw new Error("expected a commit");
    fresh.commit({
      bytes: commit.encoded,
      context: {
        sessionGeneration: "1",
        sceneRevision: "1",
        rootEpoch: "1",
        columns: COLUMNS,
        rows: ROWS,
        frame: "fresh",
        colorDepth: "ansi16",
        noColor: true,
      },
    });
    const drain = await fresh.flush();
    expect(drain.commits[0]?.nodeCount).toBe(incremental.nodeCount);
    const rectsOf = (rect: (id: number) => number): number[] => rows.map((row) => rect(row.id));
    expect(rectsOf(incremental.rowOf)).toEqual([0, 1, 2, 3]);
    const placements = drain.commits[0]?.applied?.geometry?.placements ?? [];
    const freshRows = rows.map((row) => {
      const handle = commit.handles.get(String(row.id));
      return placements.find((placement) => placement.node === String(handle?.node))?.rect.row;
    });
    expect(freshRows).toEqual([0, 1, 2, 3]);
  } finally {
    fresh.dispose();
  }
});

const tree = (mode: "visible" | "hidden"): ReactElement => (
  <div>
    <span key="a" id={1}>
      a
    </span>
    <Activity mode={mode}>
      <span key="b" id={2}>
        b
      </span>
    </Activity>
    <span key="c" id={3}>
      c
    </span>
  </div>
);

/** A page of its own for each round, with one hidden part inside another. */
const hiddenPage = (round: number): ReactElement => (
  <div key={round}>
    <Activity mode="hidden">
      <div>
        {Array.from({ length: 50 }, (_, index) => (
          <span key={index}>{`row ${index}`}</span>
        ))}
        <Activity mode="hidden">
          <p>
            <span>deep</span>
          </p>
        </Activity>
      </div>
    </Activity>
    <span>shown</span>
  </div>
);

it("deletes hidden content with the page around it", async () => {
  direct.root.render(hiddenPage(0));
  const first = await apply(direct.take());
  for (let round = 1; round <= 20; round += 1) {
    direct.root.render(hiddenPage(round));
    const step = await apply(direct.take());
    expect(step.nodeCount).toBe(first.nodeCount);
  }
});

it("hides and restores Activity content natively without recreating nodes", async () => {
  direct.root.render(tree("visible"));
  let step = await apply(direct.take());
  expect(step.nodeCount).toBe(5);
  direct.root.render(tree("hidden"));
  step = await apply(direct.take());
  // The hidden node stays alive natively, only detached.
  expect(step.nodeCount).toBe(5);
  expect(mirror.dump()).toBe('root[view[text("a"),text("c")]]');
  direct.root.render(tree("visible"));
  step = await apply(direct.take());
  expect(mirror.dump()).toBe('root[view[text("a"),text("b"),text("c")]]');
  expect(orderedBy(step.rowOf, [3, 2, 1])).toEqual([1, 2, 3]);
});
