import { fileURLToPath } from "node:url";

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  avif: "image/avif",
  bmp: "image/bmp",
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  json: "application/json",
  md: "text/markdown",
  pdf: "application/pdf",
  png: "image/png",
  svg: "image/svg+xml",
  txt: "text/plain",
  webp: "image/webp",
};

/** The MIME type a file name suggests; `application/octet-stream` when the extension is unknown. */
export function mimeForPath(path: string): string {
  const dot = path.lastIndexOf(".");
  const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (dot <= separator + 1) return "application/octet-stream";
  return MIME_BY_EXTENSION[path.slice(dot + 1).toLowerCase()] ?? "application/octet-stream";
}

const hasControl = (text: string): boolean =>
  Array.from({ length: text.length }, (_, index) => text.charCodeAt(index)).some(
    (code) => code < 0x20 || code === 0x7f,
  );
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/u;
/** A backslash escapes only the characters a shell would need escaped, so `C:\dir` keeps its slashes. */
const ESCAPABLE = " !\"#$&'()*;<>?[\\]^`{|}~";

/** Split like a shell: whitespace separates, quotes group, a backslash escapes. Null for an unclosed quote. */
function words(text: string): string[] | null {
  const out: string[] = [];
  let current: string | null = null;
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < text.length; index += 1) {
    const character = text.charAt(index);
    if (quote !== null) {
      if (character === quote) quote = null;
      else current = (current ?? "") + character;
    } else if (character === "'" || character === '"') {
      quote = character;
      current ??= "";
    } else if (
      character === "\\" &&
      text.charAt(index + 1) !== "" &&
      ESCAPABLE.includes(text.charAt(index + 1))
    ) {
      index += 1;
      current = (current ?? "") + text.charAt(index);
    } else if (/\s/u.test(character)) {
      if (current !== null) out.push(current);
      current = null;
    } else {
      current = (current ?? "") + character;
    }
  }
  if (quote !== null) return null;
  if (current !== null) out.push(current);
  return out;
}

function toPath(word: string): string | null {
  if (hasControl(word)) return null;
  if (word.startsWith("file://")) {
    try {
      return fileURLToPath(word);
    } catch {
      // A malformed or non-local file URL is not a path this machine can use.
      return null;
    }
  }
  return ABSOLUTE.test(word) ? word : null;
}

/**
 * The file paths a paste holds, as a terminal pastes a drag and drop: absolute paths or `file://`
 * URLs separated by spaces or newlines, quoted or backslash-escaped. Empty when the paste is anything
 * else, so ordinary text is never mistaken for files; more than `limit` paths is also empty.
 */
export function parsePastedPaths(text: string, limit = 32): string[] {
  const parts = words(text);
  if (parts === null || parts.length === 0 || parts.length > limit) return [];
  const paths = parts.flatMap((word) => toPath(word) ?? []);
  return paths.length === parts.length ? paths : [];
}
