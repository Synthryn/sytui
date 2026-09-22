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

export function ptyResizeCommand(path, count) {
  const resize =
    'IFS=\' \' read -r columns rows || exit; stty rows "$rows" columns "$columns" </dev/tty; kill -WINCH $$;';
  return `(${Array.from({ length: count }, () => resize).join(" ")}) < ${shellWord(path)} &`;
}

function shellWord(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

const ANSI_SEQUENCE = String.raw`(\x1b\[[0-?]*[ -/]*[@-~])*`;
const escapeRegexCharacter = (character) => character.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

export function expectAnsiVisibleText(value) {
  return [...value].map(escapeRegexCharacter).join(ANSI_SEQUENCE);
}
