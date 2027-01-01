const REDACTED_TEXT = "<redacted>";

/**
 * Sanitize opaque strings nested in a public receipt. Ordinary whitespace is
 * preserved, but terminal controls, bidi state, and credential-shaped values
 * must not cross the public boundary.
 */
export function sanitizeSytuiReceiptText(value: string, maximumLength: number): string {
  if (value.length > maximumLength) return `<text:length=${value.length}>`;
  const sanitized = replaceTerminalControls(value);
  return containsSecret(sanitized, value) ? REDACTED_TEXT : sanitized;
}
/**
 * `value` without terminal sequences, other control characters, bidi state and invisible tag
 * characters; tabs, line ends and the three flags made of tags stay.
 */
export function replaceTerminalControls(value: string): string {
  let output = "";
  let from = 0;
  /** No string sequence ends from here on: looking again at each start takes quadratic time. */
  let unended = false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    let end = index + 1;
    let shown = "\uFFFD";
    if (code === 0x1b) {
      const isString = startsString(value.charCodeAt(index + 1));
      const last = isString && unended ? null : terminalEscapeEnd(value, index);
      if (last !== null) {
        end = last + 1;
        shown = "";
      } else if (isString) unended = true;
    } else if (code === TAG_LEAD) {
      const trail = value.charCodeAt(index + 1);
      if (!(trail >= 0xdc00 && trail <= 0xdc7f)) continue;
      const flag = flagTags(value, index);
      if (flag !== undefined) {
        index += flag.length - 1;
        continue;
      }
      end = index + 2;
    } else if (!isControl(code)) continue;
    output += value.slice(from, index) + shown;
    from = end;
    index = end - 1;
  }
  return from === 0 ? value : output + value.slice(from);
}

/** The first half of U+E0000 to U+E007F, a copy of ASCII that is drawn as nothing. */
const TAG_LEAD = 0xdb40;
const BLACK_FLAG = "\u{1f3f4}";
/**
 * The tags of the flags of England, Scotland and Wales, the only ones in use. Any others behind a
 * black flag could spell words that a program reads and a person does not see.
 */
const FLAG_TAGS: readonly string[] = ["gbeng", "gbsct", "gbwls"].map(
  (region) =>
    `${Array.from(region, (letter) => String.fromCodePoint(0xe0000 + letter.charCodeAt(0))).join("")}\u{e007f}`,
);

/** The tags at `start` that complete a flag. */
function flagTags(value: string, start: number): string | undefined {
  return value.endsWith(BLACK_FLAG, start)
    ? FLAG_TAGS.find((tags) => value.startsWith(tags, start))
    : undefined;
}

function containsSecret(sanitized: string, original: string): boolean {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(sanitized))) return true;
  const normalized = normalizeSecretCandidate(original);
  return normalized !== original && SECRET_PATTERNS.some((pattern) => pattern.test(normalized));
}

function normalizeSecretCandidate(value: string): string {
  // Credential labels can be split by terminal controls without changing the
  // rendered text. Remove their sanitized replacement markers before looking
  // for secrets so a hostile diagnostic cannot evade the label patterns.
  // The result is at most 18 times as long, as Unicode guarantees for NFKC.
  const separated = value.replace(MANY_MARKS, "$&\u034F");
  return replaceTerminalControls(separated.normalize("NFKC")).replace(/\uFFFD/gu, "");
}

/**
 * As many marks on one letter as Unicode's stream-safe format allows; a joiner after them keeps
 * `normalize`, which sorts the marks of a letter, from quadratic time. The two Japanese voice
 * signs become marks.
 */
const MANY_MARKS = /[\p{M}\uFF9E\uFF9F]{30}/gu;

/** A control character other than tab and line ends, or a bidi control. */
function isControl(code: number): boolean {
  return (
    (code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x061c ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

/** Whether ESC and this character start a sequence that runs to BEL or ESC \. */
function startsString(code: number): boolean {
  return code === 0x5d || code === 0x50 || code === 0x58 || code === 0x5e || code === 0x5f;
}

export function terminalEscapeEnd(value: string, start: number): number | null {
  const next = value.charCodeAt(start + 1);
  if (next === 0x5b) {
    for (let index = start + 2; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code >= 0x40 && code <= 0x7e) return index;
    }
    return null;
  }
  if (startsString(next)) {
    for (let index = start + 2; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code === 0x07) return index;
      if (code === 0x1b && value.charCodeAt(index + 1) === 0x5c) return index + 1;
    }
    return null;
  }
  return next >= 0x40 && next <= 0x5f ? start + 1 : null;
}

// Text from a network is tried against each of these, so each takes time in proportion to its
// length: where many starts could reach over the same text, only one of them does. A URL scheme and
// the header of a JWT are therefore looked for backwards, from the character that ends them.
const SECRET_PATTERNS: readonly RegExp[] = [
  // Provider prefixes are intentionally conservative: arbitrary high-entropy
  // text is not a reliable secret signal, but these prefixes are credential
  // identifiers in their respective protocols.
  /\b(?:gh[oprsu]|github_pat|glpat|npm|pk|rk|sk|xox[baprs])[-_][A-Za-z0-9_-]{4,}\b/iu,
  // AKIA is a long-lived AWS access key and ASIA is the temporary STS form.
  // SDK errors often print only the credential identifier, with no field
  // name, so this value provenance check stands on its own.
  /\b(?:AKIA|ASIA)[0-9A-Z]{16,}\b/u,
  /\bAIza[0-9A-Za-z_-]{20,}\b/u,
  /\b(?:Bearer|Basic|JWT)\s+[^\s,;}"]+/iu,
  // Human-oriented diagnostics sometimes print a password without a JSON or
  // shell separator. Keep this form limited to password labels so ordinary
  // prose mentioning tokens remains readable.
  /\b(?:password|passwd|passphrase)\s+[^\s,;}"]+/iu,
  /\b(?:token|secret|credential)\s+(?=[^\s,;}"]*[\d_=-])[^\s,;}"]+/iu,
  /\b(?:authorization|proxy-authorization)\b["']?\s*[:=]\s*[^\s,;}"]+/iu,
  // Presigned and OAuth callback URLs carry credentials in query or fragment
  // values even when their authority has no user-info component. The group takes a word up to its
  // first URL and is not tried again with a later one.
  /(?<!\S)(?=(?<start>\S*?:\/\/(?<=\b[A-Za-z][A-Za-z0-9+.-]*:\/\/)))\k<start>\S*[?#&](?:access[_-]?token|api[_-]?key|auth(?:orization)?|client[_-]?secret|credential|password|private[_-]?key|refresh[_-]?token|secret|session[_-]?token|(?:x[-_]?(?:amz|goog(?:le)?)[-_])?sig(?:nature)?|token)\s*=\s*[^\s&#]+/iu,
  /(?<![A-Za-z0-9])(?:access(?:[_-]?(?:key|token)(?:[_-]?(?:id|secret|value))?)?|account[_-]?key|api(?:[_-]|\s)?(?:key|secret|token)|auth(?:[_-]?(?:key|token|secret))?|client[_-]?secret|connection[_-]?string|credential(?:s)?|id[_-]?token|jwt|oauth[_-]?token|passwd|password|private[_-]?key|refresh[_-]?token|sas[_-]?token|secret(?:[_-]?(?:key|token))?|security[_-]?token|session[_-]?token|shared[_-]?access[_-]?signature|signing[_-]?key|storage[_-]?key|token)\b["']?\s*[:=]\s*["']?[^\s,;}"]+/iu,
  /:\/\/(?<=\b[A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/@:]*:[^\s/@]+@/u,
  // JWT compact serialization is three-to-five base64url segments. The
  // common `eyJ`/`eyI` prefix identifies a JSON header without trusting a
  // caller-provided field name.
  /\.(?<=\b(?:eyJ|eyI)[A-Za-z0-9_-]*\.)[A-Za-z0-9_-]+\.[A-Za-z0-9_-]/u,
  /-----BEGIN\s+(?:EC\s+|OPENSSH\s+|RSA\s+)?PRIVATE\s+KEY-----/iu,
];
