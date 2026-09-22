import { closeSync, constants, openSync, writeSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

export function createPtyResizePipe(directory) {
  const path = join(directory, "pty-resize.fifo");
  const result = spawnSync("mkfifo", [path], { encoding: "utf8" });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new Error(`could not create PTY resize FIFO: ${result.stderr ?? "mkfifo failed"}`);
  }
  return path;
}

export function createPtyResizeWriter(path) {
  // An O_RDWR nonblocking open cannot wait for a reader that may never start.
  let descriptor = openSync(path, constants.O_RDWR | constants.O_NONBLOCK);
  const close = () => {
    if (descriptor === undefined) return;
    const current = descriptor;
    descriptor = undefined;
    closeSync(current);
  };
  const write = (value) => {
    if (descriptor === undefined) throw new Error("PTY resize writer is closed");
    const bytes = Buffer.from(value);
    const written = writeSync(descriptor, bytes);
    if (written !== bytes.length) throw new Error("PTY resize command was not fully written");
  };
  return {
    destroy: close,
    end(value) {
      try {
        write(value);
      } finally {
        close();
      }
    },
    write,
  };
}

export function ptyResizeCommand(path, count) {
  const readyPath = `${path}.ready`;
  const resize =
    'IFS=\' \' read -r columns rows || exit; stty rows "$rows" columns "$columns" </dev/tty; kill -WINCH $$;';
  const reader = `: > ${shellWord(readyPath)}; ${Array.from({ length: count }, () => resize).join(" ")}`;
  const waitForReader =
    `reader_pid=$!; attempt=0; until [ -f ${shellWord(readyPath)} ]; do ` +
    `attempt=$((attempt + 1)); if [ "$attempt" -ge 100 ]; then ` +
    `kill "$reader_pid" 2>/dev/null; wait "$reader_pid" 2>/dev/null; exit 1; fi; sleep 0.01; done;`;
  return `( ${reader} ) < ${shellWord(path)} & ${waitForReader}`;
}

function shellWord(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

// The parameter class excludes private CSI, including the synchronized-frame end marker.
const ANSI_SEQUENCE = String.raw`(\x1b\[[0-9;:]*[ -/]*[@-~])*`;
const escapeRegexCharacter = (character) => character.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

export function expectAnsiVisibleText(value) {
  return [...value].map(escapeRegexCharacter).join(ANSI_SEQUENCE);
}
