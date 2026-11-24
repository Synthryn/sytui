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
function replaceTerminalControls(value: string): string {
  let output = "";
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x1b) {
      const end = terminalEscapeEnd(value, index);
      if (end !== null) {
        index = end;
        continue;
      }
      output += "�";
      continue;
    }
    output +=
      (code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      (code >= 0x7f && code <= 0x9f) ||
      isBidiControl(code)
        ? "�"
        : value.charAt(index);
  }
  return output;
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
  return replaceTerminalControls(value.normalize("NFKC")).replace(/\uFFFD/gu, "");
}

function isBidiControl(code: number): boolean {
  return (
    code === 0x061c ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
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
  if (next === 0x5d || next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
    for (let index = start + 2; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code === 0x07) return index;
      if (code === 0x1b && value.charCodeAt(index + 1) === 0x5c) return index + 1;
    }
    return null;
  }
  return next >= 0x40 && next <= 0x5f ? start + 1 : null;
}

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
  // values even when their authority has no user-info component.
  /\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s]*[?#&](?:access[_-]?token|api[_-]?key|auth(?:orization)?|client[_-]?secret|credential|password|private[_-]?key|refresh[_-]?token|secret|session[_-]?token|(?:x[-_]?(?:amz|goog(?:le)?)[-_])?sig(?:nature)?|token)\s*=\s*[^\s&#]+/iu,
  /(?<![A-Za-z0-9])(?:access(?:[_-]?(?:key|token)(?:[_-]?(?:id|secret|value))?)?|account[_-]?key|api(?:[_-]|\s)?(?:key|secret|token)|auth(?:[_-]?(?:key|token|secret))?|client[_-]?secret|connection[_-]?string|credential(?:s)?|id[_-]?token|jwt|oauth[_-]?token|passwd|password|private[_-]?key|refresh[_-]?token|sas[_-]?token|secret(?:[_-]?(?:key|token))?|security[_-]?token|session[_-]?token|shared[_-]?access[_-]?signature|signing[_-]?key|storage[_-]?key|token)\b["']?\s*[:=]\s*["']?[^\s,;}"]+/iu,
  /\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/@:]*:[^\s/@]+@/u,
  // JWT compact serialization is three-to-five base64url segments. The
  // common `eyJ`/`eyI` prefix identifies a JSON header without trusting a
  // caller-provided field name.
  /\b(?:eyJ|eyI)[A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+){2,4}(?=$|[^A-Za-z0-9_-])/u,
  /-----BEGIN\s+(?:EC\s+|OPENSSH\s+|RSA\s+)?PRIVATE\s+KEY-----/iu,
];
