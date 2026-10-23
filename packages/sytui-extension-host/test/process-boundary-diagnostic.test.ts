import type * as Fs from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, rmSync, rmdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/process-permission.ts", () => ({
  resolveTrustedNodeWorkerRuntime: () => ({ executable: "/private/node", identity: {} }),
  resolveNodeWorkerRuntime: () => null,
  nodePermissionArgumentsForTrusted: () => ["--experimental-permission"],
  nodePermissionArguments: () => ["--experimental-permission"],
  nodePermissionArgumentsFor: () => ["--experimental-permission"],
  verifyNodeWorkerMetadata: () => true,
  verifyNodeWorkerProcessIdentity: () => true,
}));

const platform = Object.getOwnPropertyDescriptor(process, "platform");

describe("Linux admission diagnostics", () => {
  afterEach(() => {
    if (platform !== undefined) Object.defineProperty(process, "platform", platform);
    vi.doUnmock("node:fs");
    vi.doUnmock("node:child_process");
    vi.resetModules();
  });
  it.each([
    {
      controllers: "cpu pids",
      creates: 0,
      reason: "Linux cgroup v2 memory controller unavailable",
    },
    {
      controllers: "memory",
      creates: 1,
      reason: "Linux delegated cgroup child creation and limit setup failed",
    },
  ])(
    "identifies a failed cgroup prerequisite without exposing host errors: $reason",
    async ({ controllers, creates, reason }) => {
      vi.resetModules();
      Object.defineProperty(process, "platform", { configurable: true, value: "linux" });
      const createDirectory = vi.fn<() => never>(() => {
        throw new Error("secret=/private/credential");
      });
      vi.doMock("node:fs", async (original) => ({
        ...(await original<typeof Fs>()),
        readFileSync: () => controllers,
        mkdirSync: createDirectory,
      }));
      // Reimport after resetting the admission cache and replacing its OS dependencies.
      const { processBoundaryAvailability } = await import("../src/process-boundary.ts");
      expect(processBoundaryAvailability()).toEqual({ ok: false, reason });
      expect(processBoundaryAvailability()).toEqual({ ok: false, reason });
      expect(createDirectory).toHaveBeenCalledTimes(creates);
    },
  );

  it.each([
    ...[
      "mount --make-rprivate",
      "mount tmpfs root",
      "bind runtime file",
      "remount runtime read-only",
      "mount tmpfs dev",
      "bind device",
      "mount proc",
      "pivot_root",
      "umount old root",
    ].map((step) => ({
      stderr: `mount: /private/secret: target is busy\nsytui-mount-step:${step}\n`,
      diagnostic: `${step} failed`,
    })),
    {
      stderr: "sytui-mount-step:/private/secret\nsecret=credential",
      diagnostic: "containment checks failed",
    },
    {
      stderr: "mount: /private/secret/proc: permission denied\nsecret=credential",
      diagnostic: "fresh proc mount denied",
    },
    {
      stderr: "pivot_root: failed to change root from /private/secret: Operation not permitted",
      diagnostic: "pivot_root denied (check seccomp policy)",
    },
  ])("reports $diagnostic without forwarding subprocess stderr", async ({ stderr, diagnostic }) => {
    vi.resetModules();
    Object.defineProperty(process, "platform", { configurable: true, value: "linux" });
    const contents: Readonly<Record<string, string>> = {
      "cgroup.controllers": "memory",
      "memory.max": "67108864",
      "memory.current": "0",
      "cgroup.events": "populated 0\n",
    };
    vi.doMock("node:fs", async (original) => ({
      ...(await original<typeof Fs>()),
      mkdirSync: () => undefined,
      rmdirSync: () => undefined,
      statSync: () => undefined,
      writeFileSync: () => undefined,
      readFileSync: (path: string) => contents[path.slice(path.lastIndexOf("/") + 1)],
    }));
    vi.doMock("node:child_process", () => ({
      spawnSync: () => ({
        status: 32,
        stdout: Buffer.from(""),
        stderr: Buffer.from(stderr),
      }),
    }));
    // Reload with isolated OS failures rather than the process-wide admission cache.
    const { processBoundaryAvailability } = await import("../src/process-boundary.ts");
    expect(processBoundaryAvailability()).toEqual({
      ok: false,
      reason: `Linux authority probe: ${diagnostic} (exit 32)`,
    });
  });

  it("removes an empty cgroup directory after killing and draining it, with idempotent release", async () => {
    const root = mkdtempSync(join(tmpdir(), "sytui-cgroup-release-"));
    const leaf = join(root, "leaf");
    const writes = vi.fn<(path: string, value: string) => void>();
    const removeDirectory = vi.fn<() => void>(() => rmdirSync(leaf));
    const contents: Readonly<Record<string, string>> = {
      "memory.max": "67108864",
      "cgroup.events": "populated 0\n",
    };
    vi.resetModules();
    vi.doMock("node:fs", async (original) => ({
      ...(await original<typeof Fs>()),
      mkdirSync: () => mkdirSync(leaf),
      statSync: () => statSync(root),
      writeFileSync: writes,
      readFileSync: (path: string) => contents[path.slice(path.lastIndexOf("/") + 1)],
      rmSync: (_path: string, options: Fs.RmOptions) => rmSync(leaf, options),
      rmdirSync: removeDirectory,
    }));
    try {
      // Reload to bind the cgroup operations to this virtual filesystem fixture.
      const { createLinuxProcessCgroup } = await import("../src/process-boundary.ts");
      const cgroup = createLinuxProcessCgroup(
        {
          kind: "linux-isolated-process",
          executable: "/usr/bin/unshare",
          nodeExecutable: "/private/node",
          nodeIdentity: {
            device: 0,
            inode: 0,
            size: 0,
            mode: 0,
            uid: 0,
            gid: 0,
            modifiedMs: 0,
            changedMs: 0,
            sha256: "0".repeat(64),
          },
          accounting: "cgroup-memory",
          cgroupRoot: "/sys/fs/cgroup",
        },
        67108864,
      );
      expect(existsSync(leaf)).toBe(true);
      cgroup.release();
      cgroup.release();
      expect(writes).toHaveBeenCalledWith(`${cgroup.path}/cgroup.kill`, "1\n", "utf8");
      expect(existsSync(leaf)).toBe(false);
      expect(removeDirectory).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
