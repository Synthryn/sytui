import { describe, expect, it } from "vitest";

import { buttonView, stackView } from "./native-scene-fixtures.ts";
import {
  HostIdentityReconciler,
  lowerSemanticTreeWithMetadata,
} from "../../sytui-jsx/src/index.ts";
import { createNativeSession } from "../src/native-loader.ts";

const viewport = Object.freeze({ columns: 80, rows: 24 });

function bound<Args extends unknown[], Result>(
  receiver: object,
  method: ((...args: Args) => Result) | undefined,
  name: string,
): (...args: Args) => Result {
  if (method === undefined) throw new Error(`session lacks ${name}`);
  return (...args) => method.apply(receiver, args);
}

function root(reconciler: HostIdentityReconciler, revision: bigint, labels: readonly string[]) {
  const lowered = lowerSemanticTreeWithMetadata(
    stackView({
      id: "root",
      children: labels.map((label, index) =>
        buttonView({
          id: BigInt(index + 1),
          label,
          commandId: "activate",
          style: {
            layout: {
              width: { kind: "cells", value: 8 },
              height: { kind: "cells", value: 2 },
            },
          },
        }),
      ),
    }),
    { baseRevision: null, revision, sessionGeneration: 1n, viewport },
  );
  if (!lowered.ok) throw new Error(lowered.error.code);
  const reconciled = reconciler.reconcile(lowered.value.nativeRoot);
  return reconciled.encoded;
}

describe("native geometry deltas through a real session", () => {
  it("hands the host the full geometry the session reports after every delta drain", () => {
    const session = createNativeSession({ headless: true });
    const commitWithContext = bound(session, session.commitWithContext, "commitWithContext");
    const waitForCommit = bound(session, session.waitForCommit, "waitForCommit");
    const lastAppliedCommit = bound(session, session.lastAppliedCommit, "lastAppliedCommit");
    const reconciler = new HostIdentityReconciler();
    try {
      const commits = [
        ["alpha", "beta", "gamma"],
        ["alpha", "BETA", "gamma"],
        ["alpha", "BETA", "gamma"],
        ["alpha", "BETA"],
      ];
      commits.forEach((labels, index) => {
        const revision = BigInt(index + 1);
        const commit = commitWithContext(root(reconciler, revision, labels), {
          sessionGeneration: "1",
          sceneRevision: String(revision),
          rootEpoch: String(revision),
          ...viewport,
          targetBindings: [],
        });
        expect(waitForCommit(commit.transaction)).toBe(true);
        const [event] = session.drainEvents(1);
        // The drain sends deltas; the adapter assembles them, and the session's last-applied
        // snapshot is always the full geometry.
        expect(event?.applied?.geometry, `commit ${index + 1}`).toEqual(
          lastAppliedCommit()?.geometry,
        );
      });
    } finally {
      session.dispose();
    }
  });
});
