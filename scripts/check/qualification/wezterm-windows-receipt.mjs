#!/usr/bin/env node
// Record a WezTerm-on-Windows receipt from this Mac.
//
//   node scripts/check/qualification/wezterm-windows-receipt.mjs --app-address HOST
//        [--windows-host desktop] [--app-user USER] [--seconds N] [--out DIR] [--env KEY=VALUE]...
//
// The scenario fixture runs on THIS machine under `script -k` (raw bytes the app
// wrote and the terminal answered). The terminal is the real WezTerm GUI on the
// Windows host, connected with WezTerm's own SSH client, so no ConPTY sits in the
// graphics path. Everything on the Windows host lives in one scratch directory
// under %USERPROFILE% that is removed at the end; only the wezterm-gui processes
// this run started are stopped. The Windows session reached over SSH (session 0)
// cannot render, so pixels are never captured: the receipt is transcript-only.
//
// ConPTY is a different route: it is probed separately by `conpty-probe.js`
// (docs/site/support/terminal-routes.md records the result).
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { appNode, REPOSITORY_ROOT, SCENARIO_APP } from "./harness.mjs";
import { replayGraphics } from "./kitty-model.mjs";
import { summarizeProbeReplies } from "./probe-replies.mjs";
import {
  argument,
  copyToWindows,
  inspectHost,
  lua,
  mustSsh,
  plainValue,
  removeScratch,
  snapshotWeztermFiles,
} from "./wezterm-windows/host.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const WINDOWS_DIR = join(HERE, "wezterm-windows");
const GRID = { columns: 100, rows: 30 };
// Upper bound for the whole GUI session on the Windows side.
const APP_LIMIT_SECONDS = 110;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function weztermConfig({ address, user, identity, knownHosts }) {
  return `-- Scratch WezTerm configuration for the SyTUI qualification run; never installed.
return {
  ssh_domains = { {
    name = 'app',
    remote_address = ${lua(address)},
    username = ${lua(user)},
    multiplexing = 'None',
    ssh_option = {
      identityfile = ${lua(identity)},
      userknownhostsfile = ${lua(knownHosts)},
      stricthostkeychecking = 'yes',
    },
  } },
  initial_cols = ${GRID.columns},
  initial_rows = ${GRID.rows},
  check_for_updates = false,
}
`;
}

/** `--env KEY=VALUE` (repeatable) as shell `export` lines for the app's wrapper script. */
function appEnvironment() {
  const lines = [];
  process.argv.forEach((arg, index) => {
    if (arg !== "--env") {
      return;
    }
    const match = /^([A-Z_][A-Z0-9_]*)=([^'\n]*)$/u.exec(process.argv[index + 1] ?? "");
    if (!match) {
      throw new Error(`--env needs KEY=VALUE without quotes, got ${process.argv[index + 1]}`);
    }
    lines.push(`export ${match[1]}='${match[2]}'\n`);
  });
  return lines.join("");
}

function hostKeyLine(address) {
  const scan = spawnSync("ssh-keyscan", ["-t", "ed25519", address], { encoding: "utf8" });
  const line = scan.stdout.split("\n").find((entry) => entry.includes("ssh-ed25519"));
  if (!line) {
    throw new Error(`ssh-keyscan found no ed25519 host key on ${address}: ${scan.stderr}`);
  }
  return line;
}

async function waitForBytes(path, bytes, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while ((!existsSync(path) || statSync(path).size < bytes) && Date.now() < deadline) {
    await sleep(250);
  }
}

async function waitFor(path, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(path) && Date.now() < deadline) {
    await sleep(250);
  }
  return existsSync(path);
}

async function main() {
  const host = plainValue("windows-host", argument("windows-host", "desktop"));
  const address = plainValue(
    "app-address",
    argument("app-address", process.env.SYTUI_QUAL_APP_ADDRESS),
  );
  const user = plainValue("app-user", argument("app-user", process.env.USER));
  const settleSeconds = Number(argument("seconds", "6"));
  const outDir = argument(
    "out",
    join(REPOSITORY_ROOT, "scripts", "check", "qualification", "receipts"),
  );
  mkdirSync(outDir, { recursive: true });
  const node = appNode();
  if (!node) {
    throw new Error("Node 22.x (SYTUI_QUAL_NODE or mise node@22) is required by the native host");
  }
  const environment = appEnvironment();
  const windows = inspectHost(host);

  const work = mkdtempSync(join(tmpdir(), "sytui-wezterm-"));
  const transcriptPath = join(work, "transcript.bin");
  const pidPath = join(work, "pid");
  const donePath = join(work, "done");
  const sizePath = join(work, "size");
  const innerPath = join(work, "inner.sh");
  const inner = `echo $$ > ${pidPath}; exec env SYTUI_QUAL_SCENARIO=cards ${node} ${SCENARIO_APP}`;
  // The SSH session has no TMPDIR; the native loader snapshots the addon under it.
  writeFileSync(
    innerPath,
    `#!/bin/sh\nexport TMPDIR=${tmpdir()}\n${environment}cd ${REPOSITORY_ROOT} && stty size > ${sizePath}\nscript -q -F -k ${transcriptPath} sh -c '${inner}'\ntouch ${donePath}\nsleep 1\n`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(work, "wezterm.lua"),
    weztermConfig({
      address,
      user,
      identity: `${windows.home}\\.ssh\\id_ed25519`,
      knownHosts: `${windows.scratch}\\known_hosts`,
    }),
  );
  writeFileSync(join(work, "known_hosts"), `${hostKeyLine(address)}\n`);

  const before = snapshotWeztermFiles(host, windows.home);
  let windowsOutput = "";
  let removal = { state: "not run", removed: [] };
  try {
    mustSsh(host, `mkdir "${windows.scratch}"`);
    copyToWindows(host, "wezterm.lua", join(work, "wezterm.lua"));
    copyToWindows(host, "known_hosts", join(work, "known_hosts"));
    copyToWindows(host, "launch.ps1", join(WINDOWS_DIR, "launch.ps1"));

    const launched = spawn(
      "ssh",
      [
        "-n",
        "-o",
        "BatchMode=yes",
        host,
        `powershell -NoProfile -ExecutionPolicy Bypass -File "${windows.scratch}\\launch.ps1" -RemoteCommand "/bin/sh ${innerPath}" -WaitSeconds ${APP_LIMIT_SECONDS}`,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const chunks = [];
    launched.stdout.on("data", (chunk) => chunks.push(chunk));
    launched.stderr.on("data", (chunk) => chunks.push(chunk));
    const exited = new Promise((resolve) => launched.on("close", resolve));

    // The app is ready once it has painted; the SSH session adds start-up latency.
    if (await waitFor(pidPath, 30_000)) {
      await waitForBytes(transcriptPath, 2000, 40_000);
      await sleep(settleSeconds * 1000);
      try {
        process.kill(Number(readFileSync(pidPath, "utf8")), "SIGINT");
      } catch {
        // the app already left
      }
      await waitFor(donePath, 15_000);
    }
    await exited;
    windowsOutput = Buffer.concat(chunks).toString("utf8").trim();
  } finally {
    removal = removeScratch(host, windows, before);
  }

  const transcript = existsSync(transcriptPath) ? readFileSync(transcriptPath) : Buffer.alloc(0);
  const size = existsSync(sizePath)
    ? readFileSync(sizePath, "utf8").trim().split(" ").map(Number)
    : [];
  const grid = size.length === 2 ? { columns: size[1], rows: size[0] } : GRID;
  const replay = replayGraphics(transcript, grid);
  const route = replay.contentUploads > 0 ? "kitty-graphics" : "cell";
  const commit = spawnSync("git", ["rev-parse", "--short=12", "HEAD"], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  }).stdout.trim();
  const dirty =
    spawnSync(
      "git",
      ["status", "--porcelain", "--", ".", ":!scripts/check/qualification/receipts"],
      {
        cwd: REPOSITORY_ROOT,
        encoding: "utf8",
      },
    ).stdout.trim() !== "";
  const probe = summarizeProbeReplies(transcript);
  const assertions = {
    transcriptRecorded: transcript.length > 0,
    noProtocolViolations: replay.violations.length === 0,
    noLeftoverImagesAfterExit:
      replay.leftoverImages.length === 0 && replay.leftoverPlacements.length === 0,
    windowsScratchRemoved: removal.state === "gone",
  };
  const status = Object.values(assertions).every(Boolean) ? "transcript-only" : "fail";
  const name = `wezterm-${windows.version}-windows-x64-${commit}${dirty ? "-dirty" : ""}`;
  writeFileSync(join(outDir, `${name}.transcript.gz`), gzipSync(transcript));
  const receipt = {
    name,
    terminal: "wezterm",
    terminalVersion: windows.version,
    terminalHost:
      "win32-x64, Windows 11, WezTerm GUI started over SSH, WezTerm's own SSH client to the app host",
    appHost: `${process.platform}-${process.arch}`,
    appEnvironment: environment
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => line.replace(/^export /u, "")),
    route,
    commit,
    dirtyTree: dirty,
    grid,
    status,
    captureError:
      "Windows session 0 (the SSH logon session) has no visible window station; PrintWindow returns black, so no pixels",
    assertions,
    probe,
    graphics: {
      uploads: replay.uploads,
      contentUploads: replay.contentUploads,
      frames: replay.frameCount,
      violations: replay.violations,
      leftoverImages: replay.leftoverImages,
    },
    windows: {
      launcherOutput: windowsOutput.slice(0, 500),
      scratch: windows.scratch,
      removedFiles: removal.removed,
      scratchState: removal.state,
    },
    transcriptBytes: transcript.length,
    transcriptSha256: createHash("sha256").update(transcript).digest("hex"),
    recordedAt: new Date().toISOString(),
  };
  writeFileSync(join(outDir, `${name}.json`), `${JSON.stringify(receipt, null, 2)}\n`);
  if (status === "fail") {
    process.stderr.write(`kept ${work} for diagnosis\n`);
  } else {
    rmSync(work, { recursive: true, force: true });
  }
  process.stdout.write(`${JSON.stringify({ name, status, route, probe: probe.summary })}\n`);
  process.exitCode = status === "fail" ? 1 : 0;
}

await main();
