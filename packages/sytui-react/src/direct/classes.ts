import type { ClassContext, ClassPolicy } from "./contract.ts";

/** One token native `set-style-classes` rejects, with the compiler's reason. */
export interface UnsupportedClass {
  readonly token: string;
  readonly reason: string;
}

/** A class list split into what native `set-style-classes` accepts and the rest. */
export interface ClassClassification {
  readonly accepted: string;
  readonly unsupported: readonly UnsupportedClass[];
}

/** Pure native classifier; S2 injects the loaded artifact's `styleClasses`. */
export type ClassClassifier = (source: string) => ClassClassification;

/** Event name logged once per (token, component) for a dropped class token. */
export const UNSUPPORTED_CLASS_EVENT = "sytui.style.unsupported";

/** Bound on cached sources; dynamic class strings must not grow memory without limit. */
const MAX_CACHED_SOURCES = 1024;

export interface ClassPolicyOptions {
  readonly classify: ClassClassifier;
  /** Throw {@link UnsupportedClassError} instead of dropping and warning. */
  readonly strict?: boolean;
  /**
   * Injected logger; `@sytui/react` must not depend on `sytui`, so S2 passes
   * `logEvent` from `packages/sytui/src/logging.ts` here.
   */
  readonly log?: (event: string, fields: Readonly<Record<string, unknown>>) => void;
}

/** Strict-mode refusal naming the first unsupported token. */
export class UnsupportedClassError extends Error {
  readonly code = "SYTUI_UNSUPPORTED_CLASS";
  readonly token: string;
  readonly component: string;
  readonly reason: string;

  constructor(token: string, component: string, reason: string) {
    super(`unsupported class token "${token}" on <${component}>: ${reason}`);
    this.name = "UnsupportedClassError";
    this.token = token;
    this.component = component;
    this.reason = reason;
  }
}

export function createClassPolicy(options: ClassPolicyOptions): ClassPolicy {
  const { classify, strict = false, log } = options;
  const sources = new Map<string, ClassClassification>();
  const warned = new Set<string>();

  const classified = (source: string): ClassClassification => {
    const cached = sources.get(source);
    if (cached !== undefined) return cached;
    const result = classify(source);
    if (sources.size >= MAX_CACHED_SOURCES) sources.clear();
    sources.set(source, result);
    return result;
  };

  return {
    admit(source, context: ClassContext): string {
      const { accepted, unsupported } = classified(source);
      for (const { token, reason } of unsupported) {
        if (strict) throw new UnsupportedClassError(token, context.component, reason);
        const key = `${context.component}\0${token}`;
        if (warned.has(key)) continue;
        warned.add(key);
        log?.(UNSUPPORTED_CLASS_EVENT, {
          token,
          component: context.component,
          element: context.element,
          reason,
        });
      }
      return accepted;
    },
  };
}
