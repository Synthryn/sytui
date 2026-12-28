import { environmentValue } from "../env/env.ts";

const URI_SCHEME_PATTERN = /^([A-Za-z][A-Za-z0-9+.-]*):/u;
const SAFE_URI_SCHEMES: ReadonlySet<string> = new Set<string>(["http", "https", "mailto", "file"]);

/** Same bound as CellLink URIs in the CellFrame contract. */
const MAX_HYPERLINK_URI_LENGTH = 16_384;

/** Direction controls and tag characters make an address read as another one. */
const DISGUISE = /[\u061c\u{e0000}-\u{e007f}]/u;
/** Characters drawn as nothing: refused where they would hide which host or mailbox is named. */
const IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;

function isLinkableUri(uri: string, appSchemes: readonly string[]): boolean {
  if (
    typeof uri !== "string" ||
    uri.length === 0 ||
    uri.length > MAX_HYPERLINK_URI_LENGTH ||
    hasUnpairedSurrogate(uri) ||
    hasTerminalControl(uri)
  ) {
    return false;
  }
  const scheme = URI_SCHEME_PATTERN.exec(uri)?.[1]?.toLowerCase();
  if (scheme === undefined || !(SAFE_URI_SCHEMES.has(scheme) || appSchemes.includes(scheme))) {
    return false;
  }
  return hasSafeUriShape(uri, scheme);
}

/**
 * Whether a CellLink URI may be emitted as an OSC 8 hyperlink. Frames carry link metadata
 * unchecked, so hosts must apply this before writing the escape sequence.
 */
export function isSafeHyperlinkUri(uri: string): boolean {
  return isLinkableUri(uri, []);
}

/**
 * Returns whether `uri` is an address of an app-handled scheme (see `normalizeAppLinkSchemes`):
 * bounded, free of control characters and whitespace, with something after the colon. Such a link
 * is pressable in-app and is never a terminal hyperlink, so `isSafeHyperlinkUri` stays false.
 */
export function isSafeAppLinkUri(uri: string, appSchemes: readonly string[]): boolean {
  return appSchemes.length > 0 && isLinkableUri(uri, appSchemes);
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

/** The part of a hierarchical address that names the host. */
function authorityOf(payload: string): string {
  return payload.slice(2).split(/[/?#]/u, 1)[0] ?? "";
}

function hasSafeUriShape(uri: string, scheme: string): boolean {
  if (/\s/u.test(uri) || DISGUISE.test(uri)) return false;
  const payload = uri.slice(scheme.length + 1);
  if (scheme === "http" || scheme === "https") {
    if (!payload.startsWith("//")) return false;
    const host = authorityOf(payload);
    return host.length > 0 && !host.includes("@") && !IGNORABLE.test(host);
  }
  if (scheme === "file") {
    // A click opens whatever the address names on this machine, so the app or user opts in.
    if (environmentValue("SYTUI_FILE_LINKS") !== "1") return false;
    // Another host would have the terminal open a file on that machine.
    const host = authorityOf(payload).toLowerCase();
    return payload.startsWith("//") && (host === "" || host === "localhost");
  }
  return payload.length > 0 && !payload.startsWith("//") && !IGNORABLE.test(payload);
}
