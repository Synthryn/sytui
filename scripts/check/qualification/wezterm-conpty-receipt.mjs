#!/usr/bin/env node
// Record what WezTerm on Windows answers to SyTUI's startup probes when the program
// runs in a pane through ConPTY (a native Windows app, or Windows OpenSSH inside the pane).
//
//   node scripts/check/qualification/wezterm-conpty-receipt.mjs [--windows-host desktop] [--out DIR]
//
// A headless `wezterm-mux-server` on a socket in the scratch directory hosts one pane
// that runs `wezterm-windows/conpty-probe.js` (pure Node: the native addon has no
// verified win32 build). The probe replays the host's startup queries byte for byte
// and logs every reply. Everything lives in %USERPROFILE%\.sytui-qual, which is removed
// at the end together with the files WezTerm created in its data directory.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { REPOSITORY_ROOT } from "./harness.mjs";
import {
  argument,
  copyFromWindows,
  copyToWindows,
  inspectHost,
  lua,
  mustSsh,
  plainValue,
  removeScratch,
  snapshotWeztermFiles,
  ssh,
} from "./wezterm-windows/host.mjs";

const WINDOWS_DIR = join(dirname(fileURLToPath(import.meta.url)), "wezterm-windows");
const ESC = "\u001b";

const label = (text) => text.replaceAll(ESC, "ESC");

async function main() {
  const host = plainValue("windows-host", argument("windows-host", "desktop"));
  const outDir = argument(
    "out",
    join(REPOSITORY_ROOT, "scripts", "check", "qualification", "receipts"),
  );
  mkdirSync(outDir, { recursive: true });
  const windows = inspectHost(host);
  const work = mkdtempSync(join(tmpdir(), "sytui-conpty-"));
  const config = `-- Scratch WezTerm configuration for the SyTUI qualification run; never installed.
return {
  unix_domains = { { name = 'qual', socket_path = ${lua(`${windows.scratch}\\mux.sock`)} } },
  default_prog = { 'C:\\\\Windows\\\\System32\\\\cmd.exe' },
  initial_cols = 100,
  initial_rows = 30,
  check_for_updates = false,
}
`;
  writeFileSync(join(work, "wezterm.lua"), config);
  const before = snapshotWeztermFiles(host, windows.home);
  let launcherOutput = "";
  let removal = { state: "not run", removed: [] };
  let log = "";
  try {
    mustSsh(host, `mkdir "${windows.scratch}"`);
    copyToWindows(host, "wezterm.lua", join(work, "wezterm.lua"));
    copyToWindows(host, "conpty-probe.js", join(WINDOWS_DIR, "conpty-probe.js"));
    copyToWindows(host, "conpty.ps1", join(WINDOWS_DIR, "conpty.ps1"));
    launcherOutput = ssh(
      host,
      `powershell -NoProfile -ExecutionPolicy Bypass -File "${windows.scratch}\\conpty.ps1" -WaitSeconds 25`,
    ).out;
    if (copyFromWindows(host, "probe-log.jsonl", join(work, "probe-log.jsonl"))) {
      log = readFileSync(join(work, "probe-log.jsonl"), "utf8");
    }
  } finally {
    removal = removeScratch(host, windows, before);
  }

  const events = log
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const start = events.find((event) => event.kind === "start");
  const replies = events
    .filter((event) => event.kind === "reply")
    .map((event) => ({ probe: event.name, reply: label(event.text) }));
  const commit = spawnSync("git", ["rev-parse", "--short=12", "HEAD"], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  }).stdout.trim();
  const kgpAnswered = replies.some(
    (entry) => entry.probe.startsWith("kgp-") && entry.reply.includes("ESC_Gi="),
  );
  const assertions = {
    probeCompleted: events.some((event) => event.kind === "done"),
    graphicsRepliesReachApp: kgpAnswered,
    windowsScratchRemoved: removal.state === "gone",
  };
  const status =
    !assertions.probeCompleted || !assertions.windowsScratchRemoved ? "fail" : "transcript-only";
  const name = `wezterm-${windows.version}-windows-x64-conpty-${commit}`;
  const receipt = {
    name,
    terminal: "wezterm",
    terminalVersion: windows.version,
    route: "conpty-cell",
    terminalHost: "win32-x64, Windows 11, headless wezterm-mux-server, program in a ConPTY pane",
    commit,
    status,
    assertions,
    environment: start?.env ?? null,
    node: start?.node ?? null,
    replies,
    windows: {
      launcherOutput: launcherOutput.slice(0, 500),
      scratch: windows.scratch,
      removedFiles: removal.removed,
      scratchState: removal.state,
    },
    logSha256: createHash("sha256").update(log).digest("hex"),
    recordedAt: new Date().toISOString(),
  };
  writeFileSync(join(outDir, `${name}.json`), `${JSON.stringify(receipt, null, 2)}\n`);
  writeFileSync(join(outDir, `${name}.probe-log.jsonl`), log);
  rmSync(work, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify({ name, status, assertions })}\n`);
  process.exitCode = status === "fail" ? 1 : 0;
}

await main();
