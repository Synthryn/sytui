// Shared plumbing for the WezTerm-on-Windows receipts: the Windows desktop is reached
// only over SSH, and everything placed on it lives in one scratch directory under
// %USERPROFILE% that is removed at the end.
import { spawnSync } from "node:child_process";
import process from "node:process";

const SAFE_VALUE = /^[\w@%+=:,./~-]+$/u;
export const WEZTERM_DIR = "C:\\Program Files\\WezTerm";
export const SCRATCH_NAME = ".sytui-qual";

export function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

export function plainValue(name, value) {
  if (!value || !SAFE_VALUE.test(value) || value.startsWith("-")) {
    throw new Error(`--${name} must be a plain host, user or path, got ${JSON.stringify(value)}`);
  }
  return value;
}

export function ssh(host, command) {
  const run = spawnSync(
    "ssh",
    ["-n", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", host, command],
    {
      encoding: "utf8",
      timeout: 120_000,
    },
  );
  return { status: run.status, out: `${run.stdout}${run.stderr}`.trim() };
}

export function mustSsh(host, command) {
  const run = ssh(host, command);
  if (run.status !== 0) {
    throw new Error(`ssh ${host} ${command} failed (${run.status}): ${run.out}`);
  }
  return run.out;
}

/** `scp` into the scratch directory, which `scp` addresses relative to the Windows home. */
export function copyToWindows(host, name, path) {
  const run = spawnSync(
    "scp",
    ["-q", "-o", "BatchMode=yes", path, `${host}:${SCRATCH_NAME}/${name}`],
    {
      encoding: "utf8",
    },
  );
  if (run.status !== 0) {
    throw new Error(`scp ${name} failed: ${run.stderr}`);
  }
}

export function copyFromWindows(host, name, path) {
  const run = spawnSync(
    "scp",
    ["-q", "-o", "BatchMode=yes", `${host}:${SCRATCH_NAME}/${name}`, path],
    {
      encoding: "utf8",
    },
  );
  return run.status === 0;
}

/** Lua single-quoted string literal. */
export function lua(value) {
  return `'${value.replaceAll("\\", "\\\\")}'`;
}

/** Windows paths and WezTerm version, refusing to run over an existing scratch directory. */
export function inspectHost(host) {
  const home = mustSsh(host, "echo %USERPROFILE%");
  const scratch = `${home}\\${SCRATCH_NAME}`;
  const version = mustSsh(host, `"${WEZTERM_DIR}\\wezterm.exe" --version`);
  if (!/^wezterm \d{8}-\d{6}-[0-9a-f]+$/u.test(version)) {
    throw new Error(`unexpected WezTerm version output ${JSON.stringify(version)}`);
  }
  if (ssh(host, `if exist "${scratch}" (exit 3)`).status === 3) {
    throw new Error(`${scratch} already exists; remove it deliberately first`);
  }
  return { home, scratch, version: version.replace(/^wezterm /u, "") };
}

function weztermFiles(host, home) {
  const run = ssh(host, `dir /b "${home}\\.local\\share\\wezterm"`);
  return run.status === 0 ? run.out.split(/\r?\n/u).filter(Boolean) : [];
}

/** Names WezTerm keeps in the user's data directory before the run, so only new ones are removed. */
export function snapshotWeztermFiles(host, home) {
  return new Set(weztermFiles(host, home));
}

/**
 * Remove the scratch directory and the files WezTerm created in the user's data
 * directory during the run (never a name that existed before, and never a
 * `gui-sock-<pid>` whose process is still alive). Returns the removed paths and
 * whether the scratch directory is gone.
 */
export function removeScratch(host, { home, scratch }, before) {
  const wezHome = `${home}\\.local\\share\\wezterm`;
  const removed = [];
  for (const name of weztermFiles(host, home)) {
    const pid = /^(?:gui-sock-|.*-log-)(\d+)(?:\.txt)?$/u.exec(name)?.[1];
    const alive =
      pid !== undefined && ssh(host, `tasklist /FI "PID eq ${pid}" /NH`).out.includes(`${pid}`);
    if (!before.has(name) && !alive) {
      ssh(host, `del /q "${wezHome}\\${name}"`);
      removed.push(`${wezHome}\\${name}`);
    }
  }
  ssh(host, `rmdir /s /q "${scratch}"`);
  const state = ssh(host, `if exist "${scratch}" (echo present) else (echo gone)`).out;
  return { state, removed };
}
