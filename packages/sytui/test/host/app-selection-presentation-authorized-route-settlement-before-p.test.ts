import {
  publishAcknowledgedNativeCommit,
  publishAcknowledgedNativeMotionCommit,
} from "../../src/native-facade-publication.ts";

import type { FocusManager } from "../../src/core/interaction-focus.ts";
import { type InputInteractionHost } from "../../src/host/index.ts";
import { prepareNativePresentationBridge } from "../../src/host/render-publication-private.ts";
import { nativeInputAdmission, nativeInputRecord } from "./native-interaction-fixtures.ts";
import { describe, expect, it } from "vitest";

import {
  modalEvidence,
  modalBridge,
  preparePaintLease,
  noReentry,
  projectedSelectionFixture,
  publishedSelectionCommit,
  noPublicationReentry,
  staleProjectionCustody,
  replaceInstalledProjection,
  changedInstalledFocus,
} from "./app-selection-presentation-support.ts";

describe("authorized route settlement before paint", () => {
  it("refuses paint while an already authorized callback continues, without dropping that callback", async () => {
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    let completed = 0;
    const { host, bridge } = await modalBridge(async () => {
      entered.resolve();
      await release.promise;
      completed += 1;
      return true;
    });
    const pending = bridge.dispatchInputRecordsBatchAsync(
      [
        nativeInputRecord(1, {
          type: "key",
          key: "ArrowLeft",
          modifiers: [],
          routeGeneration: "native-source",
        }),
      ],
      [nativeInputAdmission(1)],
    );
    try {
      await entered.promise;
      const paint = preparePaintLease(host);
      try {
        expect(() =>
          prepareNativePresentationBridge(bridge, {
            ...paint,
            baselineTransaction: "1",
            transaction: "2",
            evidence: modalEvidence("2"),
            current: () => undefined,
          }),
        ).toThrow(/settled/);
      } finally {
        paint.release();
      }
      release.resolve();
      const [result] = await pending;
      expect(result?.ok).toBe(true);
      expect(completed).toBe(1);
    } finally {
      release.resolve();
      await Promise.allSettled([pending]);
      bridge.close();
      await bridge.whenClosed();
      await host.close();
    }
  });
});

describe("native presentation receipt reentry", () => {
  it("rejects recursive consume during a guard without changing native authority", async () => {
    const { host, bridge } = await modalBridge();
    const paint = preparePaintLease(host);
    const reentry: { operation: () => void } = { operation: noReentry };
    try {
      const receipt = prepareNativePresentationBridge(bridge, {
        ...paint,
        baselineTransaction: "1",
        transaction: "2",
        evidence: modalEvidence("2"),
        current: () => reentry.operation(),
      });
      reentry.operation = receipt.commit;
      expect(() => receipt.commit()).toThrow(/reentered/);
      reentry.operation = noReentry;
      expect(() => receipt.commit()).toThrow(/consumed/);
    } finally {
      paint.release();
    }
    try {
      const [baseline] = await bridge.dispatchInputRecordsBatchAsync(
        [
          nativeInputRecord(1, {
            type: "key",
            key: "ArrowLeft",
            modifiers: [],
            routeGeneration: "native-source",
          }),
        ],
        [nativeInputAdmission(1)],
      );
      expect(baseline?.ok).toBe(true);
    } finally {
      bridge.close();
      await bridge.whenClosed();
      await host.close();
    }
  });
});

describe("ordinary native projection joins selection ownership", () => {
  it("binds accepted semantic A1 after an earlier ACK against A0, before native projection B", async () => {
    const state = await projectedSelectionFixture("ack-before-accept");
    const lease = preparePaintLease(state.interaction);
    try {
      try {
        state.publish();
        expect(state.covered()).toBe(false);
      } finally {
        lease.release();
      }
      expect(state.interaction.replaceArtifacts({ ...state.original }).ok).toBe(true);
      const acceptedSemantic = state.interaction.artifacts;
      expect(acceptedSemantic).not.toBe(state.original);
      state.accept();
      expect(state.covered()).toBe(false);
      state.flush();
      expect(state.interaction.artifacts).not.toBe(acceptedSemantic);
      expect(state.covered()).toBe(true);
    } finally {
      await state.close();
    }
  });

  it("never rebinds the earlier ACK source custody when semantic A1 is accepted", async () => {
    const state = await projectedSelectionFixture("ack-before-accept");
    const lease = preparePaintLease(state.interaction);
    try {
      try {
        state.publish();
      } finally {
        lease.release();
      }
      expect(state.interaction.replaceArtifacts({ ...state.original }).ok).toBe(true);
      state.updateSource();
      state.accept();
      state.flush();
      expect(state.covered()).toBe(false);
    } finally {
      await state.close();
    }
  });

  it("accepts genuine cloned installation and pure same-scope focus ABA by complete final values", async () => {
    const snapshots: FocusManager["state"][] = [];
    const state = await projectedSelectionFixture(
      "accepted-first",
      undefined,
      (_interaction, focus) => {
        snapshots.push(focus.state);
        focus.focus(null);
        focus.focus(2n);
        snapshots.push(focus.state);
      },
    );
    try {
      state.prepareLifecycle();
      state.publish();
      expect(snapshots).toHaveLength(2);
      expect(snapshots[0]).not.toBe(snapshots[1]);
      expect(snapshots[0]).toEqual(snapshots[1]);
      expect(state.focus.state.focusedNodeId).toBe(2n);
      expect(state.covered()).toBe(true);
    } finally {
      await state.close();
    }
  });

  it.each(changedInstalledFocus)(
    "refuses lifecycle changes to installed %s values",
    async (_name, mutate) => {
      const state = await projectedSelectionFixture(
        "accepted-first",
        undefined,
        (_interaction, focus) => mutate(focus),
      );
      try {
        state.prepareLifecycle();
        state.publish();
        expect(state.interaction.artifacts).not.toBe(state.original);
        expect(state.covered()).toBe(false);
      } finally {
        await state.close();
      }
    },
  );

  it("leaves callback-installed C intact but never adopts it as native installation B", async () => {
    const installed: InputInteractionHost["artifacts"][] = [];
    const state = await projectedSelectionFixture("accepted-first", undefined, (interaction) => {
      replaceInstalledProjection(interaction, installed);
    });
    try {
      state.prepareLifecycle();
      state.publish();
      expect(installed).toHaveLength(1);
      expect(state.interaction.artifacts).not.toBe(installed[0]);
      expect(state.interaction.artifacts).toEqual(installed[0]);
      expect(state.covered()).toBe(false);
    } finally {
      await state.close();
    }
  });

  it("keeps ordinary lifecycle failure observable without minting paint authority", async () => {
    const state = await projectedSelectionFixture("accepted-first", undefined, () => {
      throw new Error("installed focus observer failed");
    });
    try {
      state.prepareLifecycle();
      expect(() => state.publish()).toThrow(/repair the element lifecycle metadata/);
      expect(state.interaction.artifacts).not.toBe(state.original);
      expect(state.covered()).toBe(false);
    } finally {
      await state.close();
    }
  });

  it.each(staleProjectionCustody)(
    "rejects changed %s custody before delayed acceptance",
    async (_name, mutate) => {
      const state = await projectedSelectionFixture("projected-first");
      try {
        state.publish();
        mutate(state);
        state.accept();
        expect(state.covered()).toBe(false);
      } finally {
        await state.close();
      }
    },
  );

  it("does not replace an unmatched ordinary receipt with stale motion, recovery or duplicate delivery", async () => {
    const state = await projectedSelectionFixture("projected-first");
    try {
      state.publish();
      const commit = publishedSelectionCommit(state.runtime);
      publishAcknowledgedNativeMotionCommit({
        ...state.options,
        currentArtifacts: state.interaction.artifacts,
        context: state.context,
        artifacts: state.original,
        semanticCommitPending: false,
        deferPublicationUntilCommit: false,
      });
      const recoveryContext = { ...state.context, recoveryOfTransaction: "0" };
      state.runtime.pendingCommits.set(state.applied.transaction, {
        bytes: new Uint8Array(),
        context: recoveryContext,
        artifacts: state.original,
      });
      publishAcknowledgedNativeCommit({
        ...state.options,
        onAcceptedAppliedCommit: noPublicationReentry,
      });
      state.options.onPublished(commit);
      state.accept();
      expect(state.covered()).toBe(true);
    } finally {
      await state.close();
    }
  });

  it("does not adopt a source update reentered from the publication notification", async () => {
    let update = noPublicationReentry;
    const state = await projectedSelectionFixture("projected-first", () => update());
    update = state.updateSource;
    try {
      state.publish();
      state.accept();
      expect(state.interaction.artifacts).not.toBe(state.original);
      expect(state.covered()).toBe(false);
      state.options.onPublished(publishedSelectionCommit(state.runtime));
      expect(state.covered()).toBe(false);
    } finally {
      await state.close();
    }
  });

  it("does not arm after a publication notification throws", async () => {
    const failure = new Error("selection publication observer failed");
    const state = await projectedSelectionFixture("projected-first", () => {
      throw failure;
    });
    try {
      expect(() => state.publish()).toThrow(failure);
      state.accept();
      expect(state.interaction.artifacts).not.toBe(state.original);
      expect(state.covered()).toBe(false);
    } finally {
      await state.close();
    }
  });

  it("retires the unmatched ordinary receipt on null and ignores generic restoration", async () => {
    const state = await projectedSelectionFixture("projected-first");
    try {
      state.publish();
      const commit = publishedSelectionCommit(state.runtime);
      state.options.onPublished(null);
      state.accept();
      expect(state.covered()).toBe(false);
      state.options.onPublished(commit);
      state.accept();
      expect(state.covered()).toBe(false);
    } finally {
      await state.close();
    }
  });

  it("keeps the acceptance lease unavailable until full deferred modal projection succeeds", async () => {
    const state = await projectedSelectionFixture("accepted-first");
    const lease = preparePaintLease(state.interaction);
    try {
      try {
        state.publish();
        expect(state.covered()).toBe(false);
        expect(state.interaction.artifacts).toBe(state.original);
        expect(state.runtime.pendingNativePublications).toHaveLength(1);
      } finally {
        lease.release();
      }
      state.flush();
      expect(state.interaction.artifacts).not.toBe(state.original);
      expect(state.interaction.artifacts?.hitRegions[1]?.rect).toEqual({
        column: 10,
        row: 1,
        width: 5,
        height: 3,
      });
      expect(
        state.interaction.artifacts?.focusScopes.find((scope) => scope.id === "dialog")?.modal,
      ).toBe(true);
      expect(state.covered()).toBe(true);
      state.accept();
      expect(state.covered()).toBe(true);
    } finally {
      await state.close();
    }
  });

  it("joins projected-first custody once and never adopts a same-looking replacement", async () => {
    const state = await projectedSelectionFixture("projected-first");
    try {
      state.publish();
      expect(state.covered()).toBe(false);
      state.accept();
      expect(state.covered()).toBe(true);
      expect(state.interaction.replaceArtifacts({ ...state.original }).ok).toBe(true);
      state.accept();
      expect(state.covered()).toBe(false);
    } finally {
      await state.close();
    }
  });
});
