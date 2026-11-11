import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const LEASE_MODULE_URL = new URL("../../src/host/ssh-resource-lease.ts", import.meta.url).href;
const PACKAGE_ROOT = new URL("../..", import.meta.url);
const REGISTRY_KEY = "sytui.ssh.remote-resource-lease-registry";
const MARKER_KEY = "sytui.ssh.remote-resource-lease";

describe("SSH resource lease authority", () => {
  it("fails closed when an invalid non-configurable registry slot is occupied", async () => {
    const output = await runIsolated(`
      const key = Symbol.for(${JSON.stringify(REGISTRY_KEY)});
      Object.defineProperty(globalThis, key, {
        configurable: false,
        value: Object.freeze({ get() {}, ensure() {} }),
      });
      try {
        await import(moduleUrl + "?invalid-slot");
        console.log("loaded");
      } catch (cause) {
        console.log(cause instanceof Error ? cause.message : String(cause));
      }
    `);
    expect(output).toContain("occupied slot is not host-owned");
  });

  it("rejects a frozen foreign marker preseed", async () => {
    const output = await runIsolated(`
      const key = Symbol.for(${JSON.stringify(MARKER_KEY)});
      const resource = {};
      Object.defineProperty(resource, key, {
        configurable: false,
        value: Object.freeze({ get() {}, ensure() {} }),
      });
      try {
        const module = await import(moduleUrl + "?foreign-marker");
        module.ensureSshResourceLease(resource);
        console.log("accepted");
      } catch (cause) {
        console.log(cause instanceof Error ? cause.message : String(cause));
      }
    `);
    expect(output).toContain("foreign lease marker");
  });

  it("shares one module marker with a frozen resource but rejects a duplicate copy", async () => {
    const output = await runIsolated(`
      const resource = {};
      const first = await import(moduleUrl + "?marker-first");
      const second = await import(moduleUrl + "?marker-second");
      const lease = first.ensureSshResourceLease(resource);
      Object.freeze(resource);
      const same = first.ensureSshResourceLease(resource) === lease;
      let duplicate = "";
      try {
        second.ensureSshResourceLease(resource);
      } catch (cause) {
        duplicate = cause instanceof Error ? cause.message : String(cause);
      }
      console.log([same, duplicate].join("|"));
    `);
    expect(output).toBe("true|SSH resource has a foreign lease marker");
  });

  it("does not allow post-install marker mutation", async () => {
    const output = await runIsolated(`
      const key = Symbol.for(${JSON.stringify(MARKER_KEY)});
      const module = await import(moduleUrl + "?immutable-authority");
      const resource = {};
      const lease = module.ensureSshResourceLease(resource);
      let mutation = "";
      try {
        Object.defineProperty(resource, key, { value: {} });
      } catch (cause) {
        mutation = cause instanceof Error ? cause.message : String(cause);
      }
      const descriptor = Object.getOwnPropertyDescriptor(resource, key);
      console.log([lease !== undefined, descriptor?.configurable, descriptor?.writable, mutation].join("|"));
    `);
    expect(output).toMatch(/^true\|false\|false\|/u);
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
