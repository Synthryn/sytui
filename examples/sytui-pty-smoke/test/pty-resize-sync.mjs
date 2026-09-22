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
  let reader = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  let writer;
  try {
    writer = openSync(path, constants.O_WRONLY | constants.O_NONBLOCK);
  } catch (error) {
    closeSync(reader);
    reader = undefined;
    throw error;
  }
  const close = () => {
    const currentWriter = writer;
    const currentReader = reader;
    writer = undefined;
    reader = undefined;
    try {
      if (currentWriter !== undefined) closeSync(currentWriter);
    } finally {
      if (currentReader !== undefined) closeSync(currentReader);
    }
  };
  const write = (value) => {
    if (writer === undefined) throw new Error("PTY resize writer is closed");
    const bytes = Buffer.from(value);
    const written = writeSync(writer, bytes);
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

export function completedFrameVisible(output, frameEnd, visibleText) {
  const frameEndIndex = output.lastIndexOf(frameEnd);
  if (frameEndIndex < 0) return "";
  let previousFrameEnd = output.lastIndexOf(frameEnd, frameEndIndex - frameEnd.length);
  if (previousFrameEnd === frameEndIndex) previousFrameEnd = -1;
  const frameStart = previousFrameEnd < 0 ? 0 : previousFrameEnd + frameEnd.length;
  const completedFrame = output.slice(frameStart, frameEndIndex + frameEnd.length);
  return visibleText(completedFrame);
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
