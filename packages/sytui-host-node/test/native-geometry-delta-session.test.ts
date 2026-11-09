import { describe, expect, it } from "vitest";

import { Button, Stack } from "../../sytui-ui/src/index.ts";
import {
  HostIdentityReconciler,
  lowerSemanticTreeWithMetadata,
} from "../../sytui-jsx/src/index.ts";
import { loadNativeBinding } from "../src/native-loader.ts";

const viewport = Object.freeze({ columns: 80, rows: 24 });
const fail = (message: string, artifactPath: string): Error =>
  new Error(`${message} (${artifactPath})`);

function root(reconciler: HostIdentityReconciler, revision: bigint, labels: readonly string[]) {
  const lowered = lowerSemanticTreeWithMetadata(
    Stack({
      id: "root",
      children: labels.map((label, index) =>
        Button({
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
    const binding = loadNativeBinding();
    const session = new binding.NativeSession({ headless: true });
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
        const commit = session.commitWithContext(root(reconciler, revision, labels), {
          sessionGeneration: "1",
          sceneRevision: String(revision),
          rootEpoch: String(revision),
          ...viewport,
          targetBindings: [],
        });
        expect(session.waitForCommit(commit.transaction)).toBe(true);
        const [event] = session.drainEvents(1);
        // The drain sends deltas; the adapter assembles them, and the session's last-applied
        // snapshot is always the full geometry.
        expect(event?.applied?.geometry, `commit ${index + 1}`).toEqual(
          session.lastAppliedCommit()?.geometry,
        );
      });
    } finally {
      session.dispose();
    }
  });
});
