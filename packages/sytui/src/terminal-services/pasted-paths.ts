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
const WINDOWS = /^(?:[A-Za-z]:[\\/]|\\\\)/u;

/**
 * Split like a shell: whitespace separates, quotes group, a backslash escapes. A word that starts as
 * a Windows path keeps its backslashes and apostrophes. Null for an unclosed quote.
 */
function words(text: string): string[] | null {
  const out: string[] = [];
  let current: string | null = null;
  let quote: "'" | '"' | null = null;
  let windows = false;
  let quotedWindows = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text.charAt(index);
    const next = text.charAt(index + 1);
    if (quote !== null) {
      if (character === quote) quote = null;
      else if (
        character === "\\" &&
        quote === '"' &&
        !quotedWindows &&
        next !== "" &&
        '$`"\\'.includes(next)
      ) {
        current += next;
        index += 1;
      } else current += character;
    } else if (/\s/u.test(character)) {
      if (current !== null) out.push(current);
      current = null;
      windows = false;
    } else {
      if (current === null) {
        current = "";
        windows = WINDOWS.test(text.slice(index, index + 3));
      }
      if (windows) current += character;
      else if (character === "'" || character === '"') {
        quote = character;
        quotedWindows = WINDOWS.test(text.slice(index + 1, index + 4));
      } else if (character === "\\" && next !== "" && (next === " " || !/\s/u.test(next))) {
        current += next;
        index += 1;
      } else current += character;
    }
  }
  if (quote !== null) return null;
  if (current !== null) out.push(current);
  return out;
}

function toPath(word: string): string | null {
  if (hasControl(word)) return null;
  if (/^file:\/\//iu.test(word)) {
    try {
      return /^file:\/\/\/[A-Za-z]:/iu.test(word)
        ? fileURLToPath(word, { windows: true })
        : fileURLToPath(word);
    } catch {
      // A malformed or non-local file URL is not a path this machine can use.
      return null;
    }
  }
  return word.startsWith("/") || WINDOWS.test(word) ? word : null;
}

/** The words as paths; null unless there is at least one and every one of them is a path. */
function allPaths(list: readonly string[] | null): string[] | null {
  if (list === null || list.length === 0) return null;
  const paths = list.flatMap((word) => toPath(word) ?? []);
  return paths.length === list.length ? paths : null;
}

/**
 * The file paths a paste holds, as a terminal pastes a drag and drop: absolute paths or `file://`
 * URLs separated by spaces or newlines, quoted or backslash-escaped. Empty when the paste is anything
 * else, and when it holds more than `limit` paths.
 *
 * `exists` settles what quoting cannot: some terminals paste one unquoted path per line, spaces and
 * all, and the lines are taken as paths when they all exist and the shell reading does not.
 */
export function parsePastedPaths(
  text: string,
  limit = 32,
  exists?: (path: string) => boolean,
): string[] {
  const shell = allPaths(words(text));
  let picked = shell;
  if (exists !== undefined && shell?.every((path) => exists(path)) !== true) {
    const lines = allPaths(
      text
        .split(/\r\n|\r|\n/u)
        .map((line) => line.trimEnd())
        .filter((line) => line !== ""),
    );
    if (lines?.every((path) => exists(path)) === true) picked = lines;
  }
  return picked === null || picked.length > limit ? [] : picked;
}
