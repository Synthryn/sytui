import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runSytuiTransaction } from "../src/adapters-transaction.ts";
import { loadConfigFile } from "../src/config/load.ts";
import { adaptPublicFailure } from "../src/error-boundary.ts";
import { ACTIVE_POINTER_ERROR } from "../src/host/interaction-pointer-state.ts";
import { interactionFailureOf, withInteractionCause } from "../src/host/interaction-handlers.ts";
import {
  dynamicLoadFailure,
  missingNativeMessage,
} from "../src/host/native-artifact-load-validation.ts";
import { invalidNativeOutputReceipt } from "../src/host/native-output.ts";
import { SshSessionServerError } from "../src/host/ssh-session-server.ts";
import { SshRemoteSessionError } from "../src/host/ssh-session-validation.ts";

describe("what a failure tells its reader", () => {
  it("offers a reinstall only on a platform that has a build", () => {
    const reinstall = "reinstall with optional dependencies";
    expect(missingNativeMessage("linux-x64-gnu", reinstall)).toContain(reinstall);
    const unsupported = missingNativeMessage("linux-x64-musl", reinstall);
    expect(unsupported).not.toContain(reinstall);
    expect(unsupported).toContain("SyTUI has no build for linux-x64-musl yet");
  });

  it.each([
    [
      "/lib/libc.so.6: version `GLIBC_2.39' not found (required by /home/ada/x.node)",
      "it needs GLIBC_2.39, which this system does not have",
    ],
    [
      "libstdc++.so.6: cannot open shared object file: No such file or directory",
      "the library libstdc++.so.6 is not installed",
    ],
    [
      "Error loading shared library libgcc_s.so.1: No such file (needed by /home/ada/x.node)",
      "the library libgcc_s.so.1 is not installed",
    ],
  ])("says which system library the native build lacks", (loader, reason) => {
    const message = dynamicLoadFailure(new Error(loader));
    expect(message).toContain(reason);
    expect(message).not.toContain("/home/ada");
  });

  it("does not repeat an unrecognized loader text, which can hold paths", () => {
    expect(dynamicLoadFailure(new Error("bad image /home/ada/x.node"))).toBe(
      "Node-API failed to load the verified native artifact",
    );
  });

  it("keeps the writer's own error behind an incomplete write", () => {
    const writer = new Error("EPIPE");
    expect(invalidNativeOutputReceipt(writer).cause).toBe(writer);
  });

  it("raises what an input handler threw, or the interaction code when it threw nothing", () => {
    const thrown = new Error("save failed");
    expect(interactionFailureOf(withInteractionCause({ ...ACTIVE_POINTER_ERROR }, thrown))).toBe(
      thrown,
    );
    expect(interactionFailureOf(ACTIVE_POINTER_ERROR)).toMatchObject({
      code: ACTIVE_POINTER_ERROR.code,
      message: ACTIVE_POINTER_ERROR.remedy,
    });
  });

  it("names the first inner failure in the headline of a combined one", () => {
    const combined = adaptPublicFailure(
      new AggregateError([new Error("disk is full"), new Error("restore failed")], "x"),
    );
    expect(combined.message).toContain("disk is full");
  });

  it("says what an SSH failure expected instead of repeating its code", () => {
    for (const error of [
      new SshSessionServerError("SYTUI_SSH_SERVER_LIMIT"),
      new SshRemoteSessionError("SYTUI_SSH_INVALID_ROUTE"),
    ]) {
      expect(error.message).toMatch(new RegExp(`^${error.code}: expected \\w`, "u"));
    }
  });

  it("carries the cause of a failed transaction", async () => {
    const result = await runSytuiTransaction({
      action: "switch-branch",
      transactionId: "switch-1",
      execute: () => {
        throw new Error("branch is locked");
      },
    });
    expect(result).toMatchObject({
      value: { error: { message: "sytui transaction action failed: branch is locked" } },
    });
  });

  it("carries the reason a config file did not load", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-error-messages-"));
    try {
      const file = join(directory, "sytui.config.mjs");
      writeFileSync(file, 'throw new Error("theme file is gone");\n');
      await expect(loadConfigFile(file)).rejects.toThrow("could not be loaded: theme file is gone");
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
});
