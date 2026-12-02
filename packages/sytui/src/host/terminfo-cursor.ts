import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { processEnvironment } from "../env/env.ts";

const MAX_TERMINFO_BYTES = 64 * 1024;
const MAGIC_LEGACY = 0x011a;
const MAGIC_EXTENDED_NUMBERS = 0x021e;
/** Index of `cup` (cursor_address) in the standard terminfo string table. */
const CUP_INDEX = 10;
const SYSTEM_DIRECTORIES = ["/etc/terminfo", "/lib/terminfo", "/usr/share/terminfo"];

type TerminfoEnvironment = Readonly<Record<string, string | undefined>>;

/**
 * Whether the compiled terminfo entry for `term` resolves on the standard
 * search path (TERMINFO, ~/.terminfo, TERMINFO_DIRS, system directories) and
 * declares absolute cursor addressing (`cup`).
 */
export function terminfoAddressesCursor(
  term: string,
  environment: TerminfoEnvironment = processEnvironment(),
  home: string = homedir(),
): boolean {
  if (!/^[\w.+@-]{1,128}$/.test(term)) return false;
  const first = term.charAt(0);
  const hex = first.charCodeAt(0).toString(16);
  for (const directory of searchDirectories(environment, home)) {
    // Most systems index by the first character; macOS and some installs index by its hex code.
    for (const bucket of [first, hex]) {
      const entry = readEntry(join(directory, bucket, term));
      if (entry !== null) return declaresCup(entry);
    }
  }
  return false;
}

function searchDirectories(environment: TerminfoEnvironment, home: string): string[] {
  const directories: string[] = [];
  const terminfo = environment["TERMINFO"];
  if (terminfo !== undefined && terminfo !== "") directories.push(terminfo);
  if (home !== "") directories.push(join(home, ".terminfo"));
  for (const entry of (environment["TERMINFO_DIRS"] ?? "").split(":")) {
    // An empty element means the compiled-in default directory.
    if (entry !== "") directories.push(entry);
  }
  directories.push(...SYSTEM_DIRECTORIES);
  return directories;
}

function readEntry(path: string): Buffer | null {
  try {
    const bytes = readFileSync(path);
    return bytes.length <= MAX_TERMINFO_BYTES ? bytes : null;
  } catch {
    return null;
  }
}

function declaresCup(bytes: Buffer): boolean {
  if (bytes.length < 12) return false;
  const magic = bytes.readUInt16LE(0);
  if (magic !== MAGIC_LEGACY && magic !== MAGIC_EXTENDED_NUMBERS) return false;
  const nameBytes = bytes.readUInt16LE(2);
  const booleans = bytes.readUInt16LE(4);
  const numbers = bytes.readUInt16LE(6);
  const strings = bytes.readUInt16LE(8);
  if (strings <= CUP_INDEX) return false;
  const numberWidth = magic === MAGIC_EXTENDED_NUMBERS ? 4 : 2;
  let offset = 12 + nameBytes + booleans;
  if (offset % 2 === 1) offset += 1;
  offset += numbers * numberWidth + CUP_INDEX * 2;
  if (offset + 2 > bytes.length) return false;
  // 0xffff marks an absent capability and 0xfffe a cancelled one.
  return bytes.readUInt16LE(offset) < 0xfffe;
}
