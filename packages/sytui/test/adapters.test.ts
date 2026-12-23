import { describe, expect, it } from "vitest";

import {
  createSytuiExternalEditorAdapter,
  runSytuiTransaction,
  type SytuiAdapterResult,
  type SytuiExternalEditorCompletion,
} from "../src/index.ts";
import { eventually } from "./support/eventually.ts";

function valueOf<Value>(result: SytuiAdapterResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function failureCode<Value>(result: SytuiAdapterResult<Value>): string {
  if (result.ok) throw new Error("expected adapter failure");
  return result.error.code;
}

describe("public takeover adapters", () => {
  it("bounds external editor handoffs and never invokes the bridge for malformed input", async () => {
    let calls = 0;
    const adapter = createSytuiExternalEditorAdapter((request) => {
      calls += 1;
      return { outcome: "completed" as const, content: `${request.content}\nupdated` };
    });
    const malformed = await adapter.handoff({
      requestId: "bad\nrequest",
      filePath: "/tmp/draft.md",
      content: "draft",
      mode: "open",
    });
    expect(malformed.ok).toBe(false);
    expect(calls).toBe(0);
    const completed = await adapter.handoff({
      requestId: "request-1",
      filePath: "/tmp/draft.md",
      content: "draft",
      maxBytes: 128,
      mode: "save",
    });
    const receipt = valueOf(completed);
    expect(receipt.outcome).toBe("completed");
    expect(receipt.content).toBe("draft\nupdated");
    expect(receipt.bytes).toBeGreaterThan(0);
    expect(calls).toBe(1);
  });

  it("returns redacted failure receipts for transactions and attempts rollback", async () => {
    const rollback: string[] = [];
    const result = await runSytuiTransaction({
      action: "settings.save",
      execute: () => {
        throw new Error("password=super-secret");
      },
      rollback: (context) => {
        rollback.push(context.failure.message);
      },
      transactionId: "txn-1",
    });
    const receipt = valueOf(result);
    expect(receipt.outcome).toBe("rolled-back");
    expect(receipt.rollback).toBe("completed");
    expect(receipt.error?.message).not.toContain("super-secret");
    expect(rollback).toHaveLength(1);

    const noRollback = valueOf(
      await runSytuiTransaction({
        action: "settings.save",
        execute: () => Promise.reject(new Error("failed")),
        transactionId: "txn-2",
      }),
    );
    expect(noRollback.rollback).toBe("unavailable");
    expect(noRollback.outcome).toBe("failed");
    expect(
      valueOf(
        await runSytuiTransaction({
          action: "settings.save",
          execute: () => "saved",
          transactionId: "txn-3",
        }),
      ).value,
    ).toBe("saved");
  });

  it("bounds editor lifecycle with cancellation, single-flight, and disposal", async () => {
    const controller = new AbortController();
    let contextSignal: AbortSignal | undefined;
    const gate = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    const adapter = createSytuiExternalEditorAdapter(async (_request, context) => {
      contextSignal = context?.signal;
      contextSignal?.addEventListener("abort", () => gate.resolve(), { once: true });
      try {
        await gate.promise;
        return { outcome: "completed" as const, content: "updated" };
      } finally {
        finished.resolve();
      }
    });
    const pending = adapter.handoff(
      { requestId: "request-1", filePath: "/tmp/draft.md", content: "draft", mode: "save" },
      { signal: controller.signal },
    );
    await eventually(() => expect(contextSignal).toBeInstanceOf(AbortSignal));
    expect(
      failureCode(
        await adapter.handoff({
          requestId: "request-2",
          filePath: "/tmp/draft.md",
          content: "draft",
          mode: "save",
        }),
      ),
    ).toBe("SYTUI_EDITOR_BUSY");
    controller.abort();
    expect(contextSignal?.aborted).toBe(true);
    gate.resolve();
    expect(valueOf(await pending).outcome).toBe("cancelled");
    await finished.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));

    const next = await adapter.handoff({
      requestId: "request-3",
      filePath: "/tmp/draft.md",
      content: "draft",
      mode: "save",
    });
    expect(valueOf(next).content).toBe("updated");
    adapter.dispose();
    expect(
      failureCode(
        await adapter.handoff({
          requestId: "request-4",
          filePath: "/tmp/draft.md",
          content: "draft",
          mode: "save",
        }),
      ),
    ).toBe("SYTUI_EDITOR_ADAPTER_CLOSED");
  });

  it("returns a bounded timeout while retaining single-flight ownership", async () => {
    const gate = Promise.withResolvers<void>();
    const adapter = createSytuiExternalEditorAdapter(
      async () => {
        await gate.promise;
        return { outcome: "completed" as const, content: "late" };
      },
      { timeoutMs: 5 },
    );
    const timedOut = await adapter.handoff({
      requestId: "request-timeout",
      filePath: "/tmp/draft.md",
      content: "draft",
      mode: "save",
    });
    expect(failureCode(timedOut)).toBe("SYTUI_EDITOR_TIMEOUT");
    expect(
      failureCode(
        await adapter.handoff({
          requestId: "request-busy",
          filePath: "/tmp/draft.md",
          content: "draft",
          mode: "save",
        }),
      ),
    ).toBe("SYTUI_EDITOR_BUSY");
    gate.resolve();
    adapter.dispose();
  });

  it("aborts an active editor handoff when the adapter is disposed", async () => {
    const gate = Promise.withResolvers<void>();
    let contextSignal: AbortSignal | undefined;
    const adapter = createSytuiExternalEditorAdapter(async (_request, context) => {
      contextSignal = context?.signal;
      await gate.promise;
      return { outcome: "completed" as const, content: "late" };
    });
    const pending = adapter.handoff({
      requestId: "request-dispose",
      filePath: "/tmp/draft.md",
      content: "draft",
      mode: "save",
    });
    await eventually(() => expect(contextSignal).toBeInstanceOf(AbortSignal));
    adapter.dispose();
    expect(contextSignal?.aborted).toBe(true);
    gate.resolve();
    expect(failureCode(await pending)).toBe("SYTUI_EDITOR_ADAPTER_CLOSED");
  });

  it("turns hostile external editor completions into redacted failures", async () => {
    const malformed = await createSytuiExternalEditorAdapter(() => ({
      outcome: "completed" as const,
      content: "updated",
      error: new Error("password=provider-secret"),
    })).handoff({
      requestId: "hostile-completion",
      filePath: "/tmp/draft.md",
      content: "draft",
      mode: "save",
    });
    expect(failureCode(malformed)).toBe("SYTUI_ADAPTER_INPUT_INVALID");
    expect(JSON.stringify(malformed)).not.toContain("provider-secret");

    const throwingCompletion = {
      get outcome(): "completed" {
        throw new Error("password=provider-secret");
      },
    } satisfies SytuiExternalEditorCompletion;
    const hostile = await createSytuiExternalEditorAdapter(() => throwingCompletion).handoff({
      requestId: "throwing-completion",
      filePath: "/tmp/draft.md",
      content: "draft",
      mode: "save",
    });
    expect(failureCode(hostile)).toBe("SYTUI_ADAPTER_INPUT_INVALID");
    expect(JSON.stringify(hostile)).not.toContain("provider-secret");
  });

  it("cancels transactions and rolls back work that started before abort", async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    let rollbackFailure: string | undefined;
    let rollbackSignalAborted: boolean | undefined;
    let executionFinished = false;
    const pending = runSytuiTransaction({
      action: "settings.save",
      execute: async (context) => {
        started.resolve();
        await new Promise<void>((resolve) => {
          context.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        await gate.promise;
        executionFinished = true;
        return "late";
      },
      rollback: (context) => {
        rollbackFailure = context.failure.message;
        rollbackSignalAborted = context.signal.aborted;
      },
      signal: controller.signal,
      transactionId: "txn-cancel",
    });
    await started.promise;
    controller.abort();

    let receiptSettled = false;
    const receiptPromise = pending.then((result) => {
      receiptSettled = true;
      return result;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(receiptSettled).toBe(false);
    expect(executionFinished).toBe(false);
    expect(rollbackFailure).toBeUndefined();
    gate.resolve();

    const receipt = valueOf(await receiptPromise);
    expect(receipt.outcome).toBe("cancelled");
    expect(receipt.rollback).toBe("completed");
    expect(receipt.error?.code).toBe("SYTUI_TRANSACTION_CANCELLED");
    expect(rollbackFailure).toContain("cancelled");
    expect(rollbackSignalAborted).toBe(false);
    expect(executionFinished).toBe(true);
  });
});
