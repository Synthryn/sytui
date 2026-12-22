import { nativeFacadeDisposalStatus } from "../src/native-facade-disposal.ts";

import { describe, expect, it } from "vitest";

import {
  NO_DISPOSAL_OBSERVER,
  includesFailure,
  paintLeaseBlocked,
  fulfilledResult,
  paintDiagnosticStage,
  rejectedBeforePaintOutput,
  paintFailureModel,
  refuseInvalidPaintTransactions,
  mismatchPaintSubmission,
  foreignPaintApplication,
  applyForeignPaintRoot,
  rejectionOf,
} from "./public-selection-paint-support.ts";

describe("paint failure JS lifecycle model", () => {
  it("refuses unprepared, unreserved, malformed, stale and duplicate binding without preventing the exact paint", async () => {
    const model = await paintFailureModel("unchanged", {
      beforeReservation: (ticket) => expect(() => ticket.bind("2")).toThrow(/cannot bind/),
      beforeSubmission: refuseInvalidPaintTransactions,
      afterAdmission: (ticket) => {
        expect(ticket.transaction).toBe("2");
        expect(() => ticket.bind("2")).toThrow(/cannot bind/);
        expect(() => ticket.bind("3")).toThrow(/cannot bind/);
        expect(ticket.transaction).toBe("2");
      },
    });
    let host: Promise<PromiseSettledResult<unknown>> | null = null;
    try {
      expect(() => model.active.bind("2")).toThrow(/cannot bind/);
      expect(model.active.transaction).toBeNull();
      expect(model.session.commits).toHaveLength(1);
      host = model.start(false);
      fulfilledResult(await model.job);
      fulfilledResult(await host);
      expect(model.session.commits).toHaveLength(2);
      expect(model.runtime.lastNativeCommit?.transaction).toBe("2");
      expect(model.state()).toMatchObject({ published: 1, outputCalls: 0 });
      expect(model.runtime.lastError).toBeNull();
    } finally {
      await model.settle();
      await host;
    }
  });

  it("keeps the admitted transaction when a foreign commit breaks its application guard", async () => {
    let beforeAdmission = NO_DISPOSAL_OBSERVER;
    const model = await paintFailureModel(undefined, { beforeAdmission: () => beforeAdmission() });
    beforeAdmission = () =>
      foreignPaintApplication(model.session, model.runtime.pendingCommitQueue, model.foreignBytes);
    const host = model.start(false);
    try {
      const failure = await rejectedBeforePaintOutput(model);
      expect(
        includesFailure(failure, "native selection paint lost its exact applied transaction"),
      ).toBe(true);
      expect(model.admissionFailure()).toMatchObject({ transaction: "2", pending: true });
      expect(model.active.transaction).toBe("2");
      expect(model.session.commits).toHaveLength(3);
      expect((await host).status).toBe("rejected");
      expect(model.state()).toMatchObject({ published: 0, outputCalls: 0 });
      expect(model.host.writes).toEqual([]);
    } finally {
      await model.settle();
      await host;
    }
  });

  it("keeps the admitted transaction when a source update breaks its owner guard", async () => {
    let beforeAdmission = NO_DISPOSAL_OBSERVER;
    const model = await paintFailureModel(undefined, { beforeAdmission: () => beforeAdmission() });
    beforeAdmission = model.changeSource;
    const host = model.start(false);
    try {
      expect(includesFailure(await rejectedBeforePaintOutput(model), model.primary)).toBe(true);
      expect(model.admissionFailure()).toMatchObject({
        transaction: "2",
        pending: true,
        cause: model.primary,
      });
      expect(model.active.transaction).toBe("2");
      expect((await host).status).toBe("rejected");
      expect(model.state()).toMatchObject({ sourceVersion: 1, published: 0, outputCalls: 0 });
    } finally {
      await model.settle();
      await host;
    }
  });

  it("refuses a missing prepared frame before retaining an unusable ticket transaction", async () => {
    const model = await paintFailureModel(undefined, { omitFrame: true });
    const host = model.start(false);
    try {
      expect(
        includesFailure(
          await rejectedBeforePaintOutput(model),
          "native paint cannot bind another admitted transaction",
        ),
      ).toBe(true);
      expect(model.admissionFailure()).toMatchObject({ transaction: null, pending: true });
      expect((await host).status).toBe("rejected");
      expect(model.state()).toMatchObject({ published: 0, outputCalls: 0 });
    } finally {
      await model.settle();
      await host;
    }
  });

  it.each(["bytes", "context"] as const)(
    "refuses unmatched submitted %s before granting ticket custody",
    async (mismatch) => {
      let beforeAdmission = NO_DISPOSAL_OBSERVER;
      const model = await paintFailureModel(undefined, {
        beforeAdmission: () => beforeAdmission(),
      });
      beforeAdmission = () => mismatchPaintSubmission(model.runtime.pendingCommitQueue, mismatch);
      const host = model.start(false);
      try {
        expect(
          includesFailure(
            await rejectedBeforePaintOutput(model),
            "native admission cannot be linked to its retained commit",
          ),
        ).toBe(true);
        expect(model.admissionFailure()).toMatchObject({ transaction: null, pending: false });
        expect((await host).status).toBe("rejected");
        expect(model.state()).toMatchObject({ published: 0, outputCalls: 0 });
        expect(model.host.writes).toEqual([]);
      } finally {
        await model.settle();
        await host;
      }
    },
  );

  it("refuses foreign applied root geometry at full preflight even when its admitted transaction matches", async () => {
    const model = await paintFailureModel();
    applyForeignPaintRoot(model.session);
    const host = model.start(false);
    try {
      expect(
        includesFailure(
          await rejectedBeforePaintOutput(model),
          "native selection paint changed its admitted frame owner or content",
        ),
      ).toBe(true);
      expect(model.active.transaction).toBe("2");
      expect(model.admissionFailure()).toBeNull();
      expect((await host).status).toBe("rejected");
      expect(model.state()).toMatchObject({ published: 0, outputCalls: 0 });
      expect(model.host.writes).toEqual([]);
    } finally {
      await model.settle();
      await host;
    }
  });

  it("holds the host lease through failed retirement after a frame subscriber changes source", async () => {
    const model = await paintFailureModel("reenter");
    const host = model.start(false);
    try {
      await paintDiagnosticStage(model.retirementStarted, host);
      fulfilledResult(await model.job);
      expect(model.state()).toMatchObject({
        ackSettled: true,
        jobSettled: true,
        hostSettled: false,
        published: 1,
        sourceVersion: 1,
      });
      expect(model.trace.indexOf("frame-subscriber")).toBeLessThan(
        model.trace.indexOf("job-settled"),
      );
      expect(model.session.lastAppliedCommit()?.transaction).toBe("2");
      expect(paintLeaseBlocked(model.interaction)).toBe(true);
      expect(model.runtime.disposed).toBe(true);
      expect(model.state().retirementSettled).toBe(false);
      expect(model.session.isDisposed()).toBe(false);
      model.rejectRetirement();
      const rendered = await host;
      expect(rendered.status).toBe("rejected");
      expect(includesFailure(rejectionOf(rendered), model.primary)).toBe(true);
      expect(includesFailure(rejectionOf(rendered), model.cleanup)).toBe(true);
      expect(model.trace.indexOf("native-retired")).toBeLessThan(
        model.trace.indexOf("host-settled"),
      );
      expect(model.disposalSnapshots).toEqual([
        { ackSettled: true, jobSettled: true, hostSettled: false },
      ]);
      expect(nativeFacadeDisposalStatus(model.owner)).toBe("failed");
      expect(model.session.isDisposed()).toBe(true);
      const closing = await model.close();
      expect(closing.status).toBe("rejected");
      expect(includesFailure(rejectionOf(closing), model.cleanup)).toBe(true);
      expect(model.host.writes).toEqual([]);
    } finally {
      await model.settle();
      await host;
    }
  });
});
