import { isSytuiError, type SytuiError } from "./errors.ts";
import { isRecord } from "./runtime/guards.ts";

/** Keep local failure reports useful without turning them into stack traces. */
export const MAX_LOCAL_FAILURE_DIAGNOSTIC_BYTES = 1_024;
export const MAX_LOCAL_FAILURE_DIAGNOSTIC_DEPTH = 8;
export const MAX_LOCAL_FAILURE_DIAGNOSTIC_TEXT_BYTES = 256;

export type SytuiFailureDiagnosticStage = "input" | "render";

export type SytuiFailureDiagnosticCategory =
  | "component"
  | "input"
  | "renderer"
  | "style"
  | "theme"
  | "unknown";

/** Optional local context. It never changes the public error shape. */
export interface SytuiFailureDiagnosticOptions {
  readonly enabled?: boolean;
  readonly stage?: SytuiFailureDiagnosticStage;
  readonly category?: SytuiFailureDiagnosticCategory;
  readonly component?: unknown;
  readonly ancestry?: readonly unknown[];
}

/** A bounded, local-only view of a render or input failure. */
export interface SytuiFailureDiagnostic {
  readonly code: string;
  readonly stage: SytuiFailureDiagnosticStage;
  readonly category: SytuiFailureDiagnosticCategory;
  readonly component: string | null;
  readonly ancestry: readonly string[];
  readonly remedy: string;
}

const DEFAULT_REMEDIES: Readonly<Record<SytuiFailureDiagnosticStage, string>> = Object.freeze({
  input: "repair the input boundary and try again",
  render: "repair the render boundary and try again",
});

const STAGES = new Set<SytuiFailureDiagnosticStage>(["input", "render"]);
const CATEGORIES = new Set<SytuiFailureDiagnosticCategory>([
  "component",
  "input",
  "renderer",
  "style",
  "theme",
  "unknown",
]);
const TEXT_ENCODER = new TextEncoder();
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_$.-]*$/u;
const PATH_OR_URL = /(?:[\\/]|:\/\/|\b[A-Za-z]:\\)/u;
const SECRET_ASSIGNMENT =
  /(?:password|passwd|passphrase|secret|token|credential|authorization|private[_-]?key)\s*[:=]\s*\S+/iu;
const AUTH_SCHEME = /\b(?:bearer|basic|jwt)\s+\S+/iu;
const SECRET_WORDS = Object.freeze([
  "password",
  "passwd",
  "passphrase",
  "secret",
  "token",
  "credential",
  "authorization",
  "privatekey",
  "apikey",
  "accesskey",
  "clientsecret",
  "refreshtoken",
]);

/**
 * Build an opt-in report from an already-adapted failure.
 *
 * The public error remains untouched. Unknown failures are intentionally
 * classified only when the caller supplies a stage; no raw error value is
 * retained or inspected beyond the bounded public shape.
 */
export function createSytuiFailureDiagnostic(
  failure: unknown,
  options: SytuiFailureDiagnosticOptions = {},
): SytuiFailureDiagnostic | null {
  try {
    if (options.enabled !== true) return null;

    const publicError = readPublicError(failure);
    const requestedStage = options.stage;
    const stage =
      requestedStage !== undefined && STAGES.has(requestedStage)
        ? requestedStage
        : publicError === null
          ? null
          : stageForCode(publicError.code);
    if (stage === null) return null;

    const requestedCategory = options.category;
    const category =
      requestedCategory !== undefined && CATEGORIES.has(requestedCategory)
        ? requestedCategory
        : categoryForFailure(publicError, stage);
    const component = componentName(options.component);
    const ancestry = componentAncestry(options.ancestry);
    const remedy = boundedRemedy(publicError?.remedy, stage);
    const code = publicError?.code ?? "SYTUI_APP_FAILURE";
    return freezeDiagnostic({
      code,
      stage,
      category,
      component,
      ancestry,
      remedy,
    });
  } catch {
    // A hostile error that throws while being read yields no diagnostic.
    return null;
  }
}

function readPublicError(value: unknown): SytuiError | null {
  try {
    if (!isSytuiError(value) || !isRecord(value)) return null;
    const snapshot = Object.freeze({
      code: value.code,
      message: value.message,
      remedy: value.remedy,
      ...(Object.hasOwn(value, "cause") ? { cause: value.cause } : {}),
      redacted: true as const,
    });
    return isSytuiError(snapshot) ? snapshot : null;
  } catch {
    // A hostile error that throws while being read yields no public snapshot.
    return null;
  }
}

function stageForCode(code: string): SytuiFailureDiagnosticStage | null {
  if (code === "SYTUI_APP_INPUT_FAILURE" || code.includes("INPUT")) return "input";
  if (code === "SYTUI_APP_RENDER_FAILURE" || code.includes("RENDER")) return "render";
  return null;
}

function categoryForFailure(
  error: SytuiError | null,
  stage: SytuiFailureDiagnosticStage,
): SytuiFailureDiagnosticCategory {
  if (error === null) return stage === "input" ? "input" : "unknown";
  const classification = `${error.code} ${error.message}`;
  if (classification.includes("THEME")) return "theme";
  if (classification.includes("STYLE")) return "style";
  if (stage === "input") return "input";
  return "renderer";
}

function componentName(value: unknown): string | null {
  try {
    if (typeof value === "function") return safeIdentifier(value.name);
    if (typeof value === "string") return safeIdentifier(value);
    return null;
  } catch {
    // A throwing name getter yields no label.
    return null;
  }
}

function componentAncestry(value: readonly unknown[] | undefined): readonly string[] {
  if (value === undefined) return Object.freeze([]);
  const labels: string[] = [];
  try {
    const count = Math.min(value.length, MAX_LOCAL_FAILURE_DIAGNOSTIC_DEPTH);
    for (let index = 0; index < count; index += 1) {
      const label = componentName(value[index]);
      if (label !== null) labels.push(label);
    }
  } catch {
    // A throwing ancestry accessor yields no labels.
    return Object.freeze([]);
  }
  return Object.freeze(labels);
}

function safeIdentifier(value: unknown): string | null {
  if (typeof value !== "string" || !IDENTIFIER.test(value) || containsSensitiveIdentifier(value)) {
    return null;
  }
  return boundedText(value);
}

function boundedRemedy(value: string | undefined, stage: SytuiFailureDiagnosticStage): string {
  if (value === undefined || PATH_OR_URL.test(value) || containsSensitiveText(value)) {
    return DEFAULT_REMEDIES[stage];
  }
  return boundedText(value);
}

function containsSensitiveText(value: string): boolean {
  if (SECRET_ASSIGNMENT.test(value) || AUTH_SCHEME.test(value)) return true;
  return SECRET_WORDS.some((word) => obfuscatedWord(value, word));
}

function containsSensitiveIdentifier(value: string): boolean {
  const normalized = value
    .normalize("NFKC")
    .replace(/[\s._-]+/gu, "")
    .toLowerCase();
  return SECRET_WORDS.some((word) => normalized.includes(word));
}

function obfuscatedWord(value: string, word: string): boolean {
  const pattern = new RegExp(word.split("").join("[\\s._-]*"), "iu");
  const match = value.match(pattern)?.[0];
  return match !== undefined && /[\s._-]/u.test(match);
}

function boundedText(value: string): string {
  let result = "";
  for (const character of value) {
    const next = result + character;
    if (TEXT_ENCODER.encode(next).byteLength > MAX_LOCAL_FAILURE_DIAGNOSTIC_TEXT_BYTES) break;
    result = next;
  }
  return result.length === 0 ? "unknown" : result;
}

function freezeDiagnostic(value: SytuiFailureDiagnostic): SytuiFailureDiagnostic {
  const diagnostic = Object.freeze({
    ...value,
    ancestry: Object.freeze([...value.ancestry]),
  });
  if (
    TEXT_ENCODER.encode(JSON.stringify(diagnostic)).byteLength > MAX_LOCAL_FAILURE_DIAGNOSTIC_BYTES
  ) {
    return Object.freeze({
      ...diagnostic,
      component: null,
      ancestry: Object.freeze([]),
      remedy: DEFAULT_REMEDIES[diagnostic.stage],
    });
  }
  return diagnostic;
}

export function isSytuiFailureDiagnostic(value: unknown): value is SytuiFailureDiagnostic {
  if (!isRecord(value)) return false;
  try {
    return (
      boundedDiagnosticText(value.code) &&
      isStage(value.stage) &&
      isCategory(value.category) &&
      (value.component === null || safeIdentifier(value.component) === value.component) &&
      Array.isArray(value.ancestry) &&
      value.ancestry.length <= MAX_LOCAL_FAILURE_DIAGNOSTIC_DEPTH &&
      value.ancestry.every((entry) => safeIdentifier(entry) === entry) &&
      boundedDiagnosticText(value.remedy) &&
      boundedRemedy(value.remedy, value.stage) === value.remedy &&
      TEXT_ENCODER.encode(JSON.stringify(value)).byteLength <= MAX_LOCAL_FAILURE_DIAGNOSTIC_BYTES
    );
  } catch {
    // An unreadable or unserializable diagnostic is not a valid diagnostic.
    return false;
  }
}

function boundedDiagnosticText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    TEXT_ENCODER.encode(value).byteLength <= MAX_LOCAL_FAILURE_DIAGNOSTIC_TEXT_BYTES
  );
}

function isStage(value: unknown): value is SytuiFailureDiagnosticStage {
  return value === "input" || value === "render";
}

function isCategory(value: unknown): value is SytuiFailureDiagnosticCategory {
  return (
    value === "component" ||
    value === "input" ||
    value === "renderer" ||
    value === "style" ||
    value === "theme" ||
    value === "unknown"
  );
}
