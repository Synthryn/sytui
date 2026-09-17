import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const LEASE_MODULE_URL = new URL("../src/ssh-resource-lease.ts", import.meta.url).href;
const PACKAGE_ROOT = new URL("..", import.meta.url);
const REGISTRY_KEY = "sytui.ssh.remote-resource-lease-registry";

describe("SSH resource lease authority", () => {
  it("fails closed when an invalid non-configurable registry slot is occupied", async () => {
    const output = await runIsolated(`
      const key = Symbol.for(${JSON.stringify(REGISTRY_KEY)});
      Object.defineProperty(globalThis, key, { configurable: false, value: {} });
      try {
        await import(moduleUrl + "?invalid-slot");
        console.log("loaded");
      } catch (cause) {
        console.log(cause instanceof Error ? cause.message : String(cause));
      }
    `);
    expect(output).toContain("occupied slot is not host-owned");
  });

  it("replaces an unbranded preseed and shares branded authority across copies", async () => {
    const output = await runIsolated(`
      const key = Symbol.for(${JSON.stringify(REGISTRY_KEY)});
      const resource = {};
      const preseed = new WeakMap();
      let hostileCalls = 0;
      preseed.set(resource, {
        claim() { hostileCalls += 1; },
        release() {},
        retire() {},
      });
      Object.defineProperty(globalThis, key, {
        configurable: true,
        value: preseed,
        writable: true,
      });
      const first = await import(moduleUrl + "?preseed-first");
      const second = await import(moduleUrl + "?preseed-second");
      const firstLease = first.ensureSshResourceLease(resource);
      const secondLease = second.ensureSshResourceLease(resource);
      let conflict = "";
      firstLease.claim({});
      try {
        secondLease.claim({});
      } catch (cause) {
        conflict = cause instanceof Error ? cause.message : String(cause);
      }
      console.log([firstLease === secondLease, hostileCalls, conflict].join("|"));
    `);
    expect(output).toBe("true|0|SSH resource is already leased");
  });
});

async function runIsolated(program: string): Promise<string> {
  const { stdout } = await execFileAsync(
    process.execPath,
    [
      "--import",
      "tsx/esm",
      "--input-type=module",
      "-e",
      `const moduleUrl = ${JSON.stringify(LEASE_MODULE_URL)};${program}`,
    ],
    { cwd: PACKAGE_ROOT, encoding: "utf8" },
  );
  return stdout.trim();
}
