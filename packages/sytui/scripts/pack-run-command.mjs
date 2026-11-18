import { spawnSync } from "node:child_process";

export function runCommand(command, args, options) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
    shell: false,
  });
  if (result.error !== undefined) {
    throw new Error(`${options.label} failed: ${result.error.message}`, { cause: result.error });
  }
  if (result.status !== 0) {
    const output = [result.stdout, result.stderr]
      .filter((value) => typeof value === "string" && value.length > 0)
      .join("\n");
    const termination =
      result.signal === null ? `code ${String(result.status)}` : `signal ${result.signal}`;
    throw new Error(`${options.label} failed with ${termination}${output ? `\n${output}` : ""}`, {
      cause: { pid: result.pid, status: result.status, signal: result.signal },
    });
  }
  return result.stdout;
}
