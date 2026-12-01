/**
 * Terminal-safe hyperlink policy shared by frame producers and hosts.
 * CellFrame keeps link metadata terminal-neutral, but hosts must apply this
 * policy before turning it into OSC 8 bytes.
 */

const URI_SCHEME_PATTERN = /^([A-Za-z][A-Za-z0-9+.-]*):/u;
const SAFE_URI_SCHEMES: ReadonlySet<string> = new Set<string>(["http", "https", "mailto", "file"]);

/** CellLink URIs use the same bounded length as the CellFrame contract. */
const MAX_HYPERLINK_URI_LENGTH = 16_384;

type HyperlinkUriRejection =
  | "empty"
  | "too-long"
  | "terminal-control"
  | "unpaired-surrogate"
  | "unsupported-scheme";

type HyperlinkUriSafety =
  | Readonly<{ readonly ok: true }>
  | Readonly<{ readonly ok: false; readonly reason: HyperlinkUriRejection }>;

/**
 * Classifies a URI for terminal hyperlink emission without resolving or
 * fetching it. Only conservative web, email and file schemes are linkable.
 */
function classifyHyperlinkUri(uri: string, appSchemes: readonly string[] = []): HyperlinkUriSafety {
  if (typeof uri !== "string") {
    return Object.freeze({ ok: false, reason: "unsupported-scheme" });
  }
  if (uri.length === 0) return Object.freeze({ ok: false, reason: "empty" });
  if (uri.length > MAX_HYPERLINK_URI_LENGTH) {
    return Object.freeze({ ok: false, reason: "too-long" });
  }
  if (hasUnpairedSurrogate(uri)) {
    return Object.freeze({ ok: false, reason: "unpaired-surrogate" });
  }
  if (hasTerminalControl(uri)) {
    return Object.freeze({ ok: false, reason: "terminal-control" });
  }
  const scheme = URI_SCHEME_PATTERN.exec(uri)?.[1];
  const lower = scheme?.toLowerCase();
  if (lower === undefined || !(SAFE_URI_SCHEMES.has(lower) || appSchemes.includes(lower))) {
    return Object.freeze({ ok: false, reason: "unsupported-scheme" });
  }
  if (!hasSafeUriShape(uri, lower)) {
    return Object.freeze({ ok: false, reason: "unsupported-scheme" });
  }
  return Object.freeze({ ok: true });
}

/** Returns whether a CellLink URI may be emitted as an OSC 8 hyperlink. */
export function isSafeHyperlinkUri(uri: string): boolean {
  return classifyHyperlinkUri(uri).ok;
}

/**
 * Returns whether `uri` is an address of an app-handled scheme (see `normalizeAppLinkSchemes`):
 * bounded, free of control characters and whitespace, with something after the colon. Such a link
 * is pressable in-app and is never a terminal hyperlink, so `isSafeHyperlinkUri` stays false.
 */
export function isSafeAppLinkUri(uri: string, appSchemes: readonly string[]): boolean {
  return appSchemes.length > 0 && classifyHyperlinkUri(uri, appSchemes).ok;
}

const APP_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]{0,63}$/u;

/**
 * Lower-cases and validates app link scheme names (`"sypi-address"`, no colon). Names that are
 * malformed or already terminal-safe schemes are dropped, so an app cannot widen what reaches OSC 8.
 */
export function normalizeAppLinkSchemes(schemes: readonly string[] | undefined): readonly string[] {
  if (schemes === undefined) return [];
  const out = new Set<string>();
  for (const name of schemes) {
    const lower = typeof name === "string" ? name.toLowerCase() : "";
    if (APP_SCHEME_PATTERN.test(lower) && !SAFE_URI_SCHEMES.has(lower)) out.add(lower);
  }
  return [...out];
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (Number.isNaN(next) || next < 0xdc00 || next > 0xdfff) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function hasTerminalControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069) ||
      code === 0x200e ||
      code === 0x200f
    ) {
      return true;
    }
  }
  return false;
}

function hasSafeUriShape(uri: string, scheme: string): boolean {
  if (/\s/u.test(uri)) return false;
  const payload = uri.slice(scheme.length + 1);
  if (scheme === "http" || scheme === "https") {
    if (!payload.startsWith("//")) return false;
    const authority = payload.slice(2).split(/[/?#]/u, 1)[0] ?? "";
    return authority.length > 0 && !authority.includes("@");
  }
  if (scheme === "file") return payload.startsWith("//");
  return payload.length > 0 && !payload.startsWith("//");
}
