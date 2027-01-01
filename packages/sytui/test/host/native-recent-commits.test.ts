import { describe, expect, it } from "vitest";

import type { NativeIdentityIndex } from "../../src/host/native-interaction-evidence.ts";
import { NativeRecentCommits } from "../../src/host/native-recent-commits.ts";
import {
  artifacts as baseArtifacts,
  evidence as baseEvidence,
  identity,
  target,
} from "./native-interaction-fixtures.ts";

const BUTTON = 1n;

interface Control {
  readonly node: bigint;
  readonly command: string;
  readonly generation?: bigint;
}

/** A frame with these controls; `searches` counts how often its nodes are read. */
function frame(transaction: number, controls: readonly Control[]) {
  const counted = { searches: 0 };
  const artifacts = {
    ...baseArtifacts(),
    commandTargets: controls.map(({ node, command }) => ({
      nodeId: node,
      actionId: node,
      commandId: command,
      semanticCommandId: command,
    })),
    get targets() {
      counted.searches += 1;
      return controls.map(({ node }) => target(node));
    },
  };
  const key = { transaction: `${transaction}`, sceneRevision: `${transaction}`, rootEpoch: "1" };
  const evidence: NativeIdentityIndex = {
    byNode: new Map(
      controls.map(({ node, generation }) => [node.toString(), identity(node, generation)]),
    ),
    commit: { ...baseEvidence().commit, ...key },
    sceneRevision: key.sceneRevision,
  };
  return { artifacts, counted, evidence, key };
}

type Frame = ReturnType<typeof frame>;

function history(frames: readonly Frame[]): NativeRecentCommits {
  const commits = new NativeRecentCommits();
  for (const { evidence, artifacts } of frames) commits.record(evidence, artifacts);
  return commits;
}

const save = (node: bigint, generation?: bigint): Control => ({
  node,
  command: "save",
  ...(generation === undefined ? {} : { generation }),
});

/** What the screen shows in turn; the third frame is replaced before it is published. */
const SKIPPED = 2;
const SHOWN: readonly (readonly Control[])[] = [
  [save(1n), save(2n)],
  [save(3n), save(1n), save(2n)],
  [save(1n)],
  [save(2n), save(1n), save(3n)],
  [save(1n), { node: 3n, command: "delete" }],
  [save(1n), save(2n, 2n), save(3n)],
];

const frames = (): readonly Frame[] => SHOWN.map((controls, index) => frame(index + 1, controls));

/** Every control of every frame, asked about in every later one. */
const QUESTIONS = SHOWN.flatMap((_, now) =>
  SHOWN.slice(0, now + 1).flatMap((_controls, since) =>
    [1n, 2n, 3n].map((node) => ({ node, now, since })),
  ),
);

/** Whether `node` is in the frame `now` what it was in the frame `since`. */
function unchanged(all: readonly Frame[], { node, now, since }: (typeof QUESTIONS)[number]) {
  const shown = all.filter((_, index) => index <= now && index !== SKIPPED);
  const { artifacts, evidence } = all.at(now) ?? frame(0, []);
  const { key } = all.at(since) ?? frame(0, []);
  return history(shown).targetsUnchangedSince(key, [node], artifacts, evidence);
}

describe("the control that input was aimed at in an earlier frame", () => {
  it("is looked for once in each frame, however many events ask", () => {
    const [shown, now] = [frame(1, [save(BUTTON)]), frame(2, [save(BUTTON)])];
    const commits = history([shown, now]);
    const answers = Array.from({ length: 50 }, () =>
      commits.targetsUnchangedSince(shown.key, [BUTTON], now.artifacts, now.evidence),
    );
    expect(new Set(answers)).toEqual(new Set([true]));
    expect([shown.counted.searches, now.counted.searches]).toEqual([1, 1]);
  });

  it("is the same as if nothing were kept, whatever comes, goes, moves or is skipped", () => {
    const fresh = QUESTIONS.map((question) => unchanged(frames(), question));
    const kept = frames();
    expect(QUESTIONS.map((question) => unchanged(kept, question))).toEqual(fresh);
    expect(QUESTIONS.map((question) => unchanged(kept, question))).toEqual(fresh);
  });

  it("is not one that went and came back, or that had another command for a while", () => {
    const kept = frames();
    const now = SHOWN.length - 1;
    expect(unchanged(kept, { node: 1n, now, since: 0 })).toBe(true);
    expect(unchanged(kept, { node: 2n, now, since: 0 })).toBe(false);
    expect(unchanged(kept, { node: 3n, now, since: 3 })).toBe(true);
    expect(unchanged(kept, { node: 3n, now, since: 4 })).toBe(false);
  });
});
