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

/** A frame with one button, which runs `command`; `searches` counts how often its nodes are read. */
function frame(transaction: number, command: string) {
  const counted = { searches: 0 };
  const artifacts = {
    ...baseArtifacts(),
    commandTargets: [
      { nodeId: BUTTON, actionId: 1n, commandId: command, semanticCommandId: command },
    ],
    get targets() {
      counted.searches += 1;
      return [target(BUTTON)];
    },
  };
  const key = { transaction: `${transaction}`, sceneRevision: `${transaction}`, rootEpoch: "1" };
  const evidence: NativeIdentityIndex = {
    byNode: new Map([[BUTTON.toString(), identity(BUTTON)]]),
    commit: { ...baseEvidence().commit, ...key },
    sceneRevision: key.sceneRevision,
  };
  return { artifacts, counted, evidence, key };
}

describe("the control that input was aimed at in an earlier frame", () => {
  it("is looked for once in each frame, however many events ask", () => {
    const [shown, now] = [frame(1, "save"), frame(2, "save")];
    const commits = new NativeRecentCommits();
    commits.record(shown.evidence, shown.artifacts);
    commits.record(now.evidence, now.artifacts);
    const unchanged = Array.from({ length: 50 }, () =>
      commits.targetsUnchangedSince(shown.key, [BUTTON], now.artifacts, now.evidence),
    );
    expect(new Set(unchanged)).toEqual(new Set([true]));
    expect([shown.counted.searches, now.counted.searches]).toEqual([1, 1]);
  });

  it("is another one once a later frame gives it another command", () => {
    const [shown, same, other] = [frame(1, "save"), frame(2, "save"), frame(3, "delete")];
    const commits = new NativeRecentCommits();
    for (const { evidence, artifacts } of [shown, same, other]) commits.record(evidence, artifacts);
    const unchangedIn = ({ artifacts, evidence }: typeof shown) =>
      commits.targetsUnchangedSince(shown.key, [BUTTON], artifacts, evidence);
    expect([same, other, same].map(unchangedIn)).toEqual([true, false, true]);
  });
});
