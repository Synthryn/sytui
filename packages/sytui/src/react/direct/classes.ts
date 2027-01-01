import type { SliceMutation } from "../../jsx/index.ts";
import type { ClassContext, ClassFlush, ClassPolicy, ClassProblem } from "./contract.ts";
import { isProduction } from "../../env/env.ts";
import { leadsWithLimitId, limitReason } from "./class-limits.ts";
import { OVERRIDES } from "../../jsx/class-names.ts";

/** Event name logged once per (token, component) for a candidate the direct path cannot apply. */
const UNSUPPORTED_CLASS_EVENT = "sytui.style.unsupported";
/** A picture whose bytes the engine could not decode; reported like a class diagnostic. */
export const IMAGE_FAILED_CODE = "SYTUI_IMAGE_DECODE_FAILED";

const UNKNOWN_CLASS_CODE = "SYTUI_STYLE_UNKNOWN_CLASS";
const UNREPRESENTABLE_CLASS_CODE = "SYTUI_STYLE_UNSUPPORTED_CLASS";

const UNKNOWN_REASON = "the official Tailwind compiler emits no CSS for it in this theme";
const UNKNOWN_REMEDY =
  "use a Tailwind v4 utility or variant, or declare the name in the app theme (@theme or customVariants)";
const UNSUPPORTED_REMEDY =
  "use an equivalent supported utility; the Tailwind compatibility table lists what a terminal can represent";

/** `group` and `peer` (optionally named) are markers: official Tailwind emits no CSS for them. */
const MARKER = /^(?:group|peer)(?:\/.+)?$/u;
/** A `var()` in a value or in serialized declarations, and the variable it reads. */
const VARIABLE_READ = /var\(\s*(--[^\s,()"\\]+)/gu;
const variablesIn = (text: string): string[] =>
  Array.from(text.matchAll(VARIABLE_READ), ([, name = ""]) => name);

/**
 * The variables a record's own custom properties read. They are inherited as text by descendants,
 * whose programs do not carry the theme's values. Tailwind's `--tw-*` compose on one element.
 */
const handedDown = ({ declarations = [] }: ProgramIdentity): string[] =>
  declarations.flatMap(({ property, value = "" }) =>
    property.startsWith("--") && !property.startsWith("--tw-") ? variablesIn(value) : [],
  );

/** The slice of the official compiler the policy needs; `@synthryn/sytui`'s `TailwindCompiler` satisfies it. */
interface ProgramCompileResult<Program extends ProgramIdentity> {
  readonly records: readonly Program[];
  readonly unknown: readonly string[];
  readonly unsupported: readonly {
    readonly candidate: string;
    readonly reason: string;
    readonly noEffect?: true;
  }[];
  readonly generation: number;
}

/** A class the compiler refused: one Tailwind does not have, or one SyTUI does not draw. */
export interface RefusedClass {
  readonly name: string;
  readonly reason: "unknown" | "unsupported";
}

export interface ProgramIdentity {
  readonly programId: number;
  readonly declarations?: readonly {
    readonly property: string;
    readonly value?: string;
    readonly important: boolean;
  }[];
  readonly conditions?: unknown;
  readonly subject?: unknown;
  readonly filter?: unknown;
}

const sides = (name: string): readonly string[] =>
  ["top", "right", "bottom", "left"].map((side) => `${name}-${side}`);
const edges = (name: string): Readonly<Record<string, readonly string[]>> => ({
  [name]: [...sides(name), `${name}-inline-start`, `${name}-inline-end`],
  [`${name}-inline`]: [
    `${name}-left`,
    `${name}-right`,
    `${name}-inline-start`,
    `${name}-inline-end`,
  ],
  [`${name}-block`]: [`${name}-top`, `${name}-bottom`],
});
/** What a shorthand sets; any other property stands for itself. */
const LONGHANDS: Readonly<Record<string, readonly string[]>> = {
  ...edges("padding"),
  ...edges("margin"),
  inset: ["top", "right", "bottom", "left", "inset-inline-start", "inset-inline-end"],
  "inset-inline": ["left", "right", "inset-inline-start", "inset-inline-end"],
  "inset-block": ["top", "bottom"],
  gap: ["row-gap", "column-gap"],
  overflow: ["overflow-x", "overflow-y"],
  flex: ["flex-grow", "flex-shrink", "flex-basis"],
  "border-radius": ["top-left", "top-right", "bottom-left", "bottom-right"].map(
    (corner) => `border-${corner}-radius`,
  ),
  ...Object.fromEntries(
    ["width", "color", "style"].map((part) => [
      `border-${part}`,
      ["top", "right", "bottom", "left"].map((side) => `border-${side}-${part}`),
    ]),
  ),
};
const longhands = (property: string): readonly string[] => LONGHANDS[property] ?? [property];

/** A component's own state attributes and the words Tailwind has for them: an author's `hover:` replaces a default `data-[hovered]:`. */
const STATE_WORDS: Readonly<Record<string, string>> = {
  hovered: "hover",
  pressed: "active",
  focused: "focus",
  "focus-visible": "focus-visible",
  "focus-within": "focus-within",
  disabled: "disabled",
};

const scopes = new WeakMap<ProgramIdentity, string>();

/** Where a program applies: only programs of the same scope compete. `@supports` and `(hover: hover)` guard a rule, they do not aim it. */
function scopeOf(record: ProgramIdentity): string {
  let scope = scopes.get(record);
  if (scope === undefined) {
    scope = scopeText(record);
    scopes.set(record, scope);
  }
  return scope;
}

const scopeText = (record: ProgramIdentity): string =>
  JSON.stringify([record.conditions, record.subject, record.filter], (_key, value: unknown) => {
    if (Array.isArray(value)) {
      const entries: readonly unknown[] = value;
      return entries.filter((entry) => !isGuard(entry));
    }
    if (
      !isCondition(value) ||
      value.kind !== "attr" ||
      value.namespace !== "data" ||
      value.op !== "present"
    )
      return value;
    const name = STATE_WORDS[String(value.name)];
    return name === undefined ? value : { kind: "state", name };
  });
const isCondition = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && "kind" in value;
const isGuard = (value: unknown): boolean =>
  isCondition(value) &&
  (value.kind === "supports" || (value.kind === "media" && value.feature === "hover"));

/** `lists` in rising priority: a program goes when later lists set everything it sets under the same conditions. */
export function withoutOverridden<Program extends ProgramIdentity>(
  lists: readonly (readonly Program[])[],
): Program[] {
  const later = new Map<string, Set<string>>();
  const kept: Program[][] = [];
  for (const list of lists.toReversed()) {
    const mine = list.filter((record) => {
      const covered = later.get(scopeOf(record));
      if (covered === undefined || record.declarations === undefined) return true;
      return record.declarations.some(
        ({ property, important }) =>
          important || longhands(property).some((name) => !covered.has(name)),
      );
    });
    for (const record of mine) {
      const scope = scopeOf(record);
      const set = later.get(scope) ?? new Set<string>();
      for (const { property } of record.declarations ?? [])
        for (const name of [property, ...longhands(property)]) set.add(name);
      later.set(scope, set);
    }
    kept.unshift(mine);
  }
  return kept.flat();
}

/** `source` without its separators, and its lists in rising priority. */
export function classLists(source: string): {
  readonly plain: string;
  readonly lists: readonly string[];
} {
  if (!source.includes(OVERRIDES)) return { plain: source, lists: [source] };
  const lists = source
    .split(/(?:^|\s+)\|(?=\s|$)/u)
    .map((list) => list.trim())
    .filter((list) => list !== "");
  return { plain: lists.join(" "), lists };
}

/** The compiler, given class strings that may hold lists of rising priority (`cn`); the sheet only ever sees plain ones. */
function readingLists<Program extends ProgramIdentity>(
  sheet: ProgramCompiler<Program>,
): ProgramCompiler<Program> {
  // The winners of a `cn` string, until the sheet changes: every admission asks again.
  const merged = new Map<string, { generation: number; records: readonly Program[] }>();
  return {
    compileClasses: (source) => {
      const { plain, lists } = classLists(source);
      const result = sheet.compileClasses(plain);
      if (lists.length < 2) return result;
      let known = merged.get(source);
      if (known?.generation !== result.generation) {
        const records = withoutOverridden(lists.map((list) => sheet.compileClasses(list).records));
        known = { generation: result.generation, records };
        merged.set(source, known);
      }
      return { ...result, records: known.records };
    },
    prime: (sources) => sheet.prime(sources.map((source) => classLists(source).plain)),
    compileInline: (source) => sheet.compileInline(source),
    retain: (source) => sheet.retain(classLists(source).plain),
    release: (source) => {
      merged.delete(source);
      sheet.release(classLists(source).plain);
    },
    takeRetired: () => sheet.takeRetired(),
    onChange: (listener) => sheet.onChange?.(listener),
  };
}

export interface ProgramCompiler<Program extends ProgramIdentity> {
  compileClasses(source: string): ProgramCompileResult<Program>;
  /** Compiles the new tokens of all `sources` with one sheet rebuild; results stay those of `compileClasses`. */
  prime(sources: readonly string[]): void;
  /** Serialized `{property,value}[]` from the intrinsic style prop; uses the same native lowering. */
  compileInline(source: string): readonly Program[];
  retain(source: string): void;
  release(source: string): void;
  takeRetired(): number[];
  /** Calls `listener` when a background build changed what `compileClasses` answers. */
  onChange?(listener: () => void): unknown;
}

export interface ClassPolicyOptions<Program extends ProgramIdentity> {
  readonly compiler: ProgramCompiler<Program>;
  /** The SYTP packet of one record; the React layer must not depend on the host, so the host passes it. */
  readonly encode: (record: Program) => Uint8Array;
  /** Throw {@link UnsupportedClassError} instead of dropping and warning. */
  readonly strict?: boolean;
  /** Asks the host for a frame when the compiler learned a class after it was admitted. */
  readonly requestFrame?: () => void;
  /**
   * Told the variables inline styles read, so that the theme's are declared before the commit
   * attaches them; told none when the compiler's sheet changed.
   */
  readonly declareVariables?: (names: readonly string[]) => void;
  /** Injected logger; the host passes `logEvent` from `packages/sytui/src/core/logging.ts`. */
  readonly log?: (event: string, fields: Readonly<Record<string, unknown>>) => void;
}

/** Strict-mode refusal naming the first unsupported token. */
export class UnsupportedClassError extends Error {
  readonly code: string;
  readonly token: string;
  readonly component: string;
  readonly reason: string;
  readonly remedy: string;

  constructor(code: string, token: string, component: string, reason: string, remedy: string) {
    super(`unsupported class token "${token}" on <${component}>: ${reason}. ${remedy}`);
    this.name = "UnsupportedClassError";
    this.code = code;
    this.token = token;
    this.component = component;
    this.reason = reason;
    this.remedy = remedy;
  }
}

/** Packets per `register-programs` and the bytes one operation may carry. */
const MAX_PACKETS = 256;
const MAX_REGISTER_BYTES = 1024 * 1024;

interface Retained {
  count: number;
  ids: readonly number[];
  /** Where the source was first admitted: diagnostics of a later resolution name it. */
  readonly context: ClassContext;
}

function sameBytes(left: Uint8Array | undefined, right: Uint8Array): boolean {
  if (left === undefined || left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

export function sameIds(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

/** Packets split under the operation bounds, in registration order. */
function registerOperations(packets: readonly Uint8Array[]): SliceMutation[] {
  const operations: SliceMutation[] = [];
  let batch: Uint8Array[] = [];
  let bytes = 0;
  const close = (): void => {
    if (batch.length > 0) operations.push({ kind: "register-programs", programs: batch });
    batch = [];
    bytes = 0;
  };
  for (const packet of packets) {
    if (
      batch.length === MAX_PACKETS ||
      (batch.length > 0 && bytes + packet.byteLength > MAX_REGISTER_BYTES)
    ) {
      close();
    }
    batch.push(packet);
    bytes += packet.byteLength;
  }
  close();
  return operations;
}

/** Retired ids split under the operation bound: a loaded host coalesces many commits into one flush. */
function retireOperations(ids: readonly number[]): SliceMutation[] {
  const operations: SliceMutation[] = [];
  for (let start = 0; start < ids.length; start += MAX_PACKETS) {
    operations.push({ kind: "retire-programs", programIds: ids.slice(start, start + MAX_PACKETS) });
  }
  return operations;
}

/** The native evaluator's code for a declaration that cannot change its node. */
const NO_EFFECT_CLASS_CODE = "SYTUI_STYLE_NO_EFFECT";

/** One refusal: strict throws it, otherwise it is logged once per (component, token). */
function createReporter(
  strict: boolean,
  log: ClassPolicyOptions<ProgramIdentity>["log"],
): (problem: ClassProblem, context: ClassContext) => void {
  const warned = new Set<string>();
  return (problem, context) => {
    const { token, code, reason, remedy } = problem;
    if (code === IMAGE_FAILED_CODE) {
      const { component, element, owner } = context;
      log?.("sytui.image.failed", { code, reason, remedy, component, element, owner });
      return;
    }
    // Advisory codes describe valid CSS that does nothing here: worth a warning, never a failure.
    const advice = leadsWithLimitId(code);
    if (strict && code !== NO_EFFECT_CLASS_CODE && !advice) {
      throw new UnsupportedClassError(code, token, context.component, reason, remedy);
    }
    // Unknown-class and limitation warnings (their reason leads with the `SYTUI_LIMIT_*` id) are
    // development aids; strict mode still fails in production.
    if ((code === UNKNOWN_CLASS_CODE || advice || leadsWithLimitId(reason)) && isProduction())
      return;
    // One inline property may name one missing variable after another: each is its own report.
    const missing = code === "SYTUI_CSS_UNRESOLVED_VARIABLE" ? reason : "";
    const key = `${context.component}\0${token}\0${missing}`;
    if (warned.has(key)) return;
    warned.add(key);
    log?.(UNSUPPORTED_CLASS_EVENT, {
      ...problem,
      component: context.component,
      element: context.element,
      owner: context.owner,
    });
  };
}

function classProblems(result: ProgramCompileResult<ProgramIdentity>): ClassProblem[] {
  return [
    ...result.unknown
      .filter((token) => !MARKER.test(token))
      .map((token) => ({
        token,
        code: UNKNOWN_CLASS_CODE,
        reason: UNKNOWN_REASON,
        remedy: UNKNOWN_REMEDY,
      })),
    ...result.unsupported.map(({ candidate, reason, noEffect }) => ({
      token: candidate,
      code: noEffect === true ? NO_EFFECT_CLASS_CODE : UNREPRESENTABLE_CLASS_CODE,
      reason: limitReason(reason),
      remedy: UNSUPPORTED_REMEDY,
    })),
  ];
}

function reportProblems(
  report: ReturnType<typeof createReporter>,
  source: string,
  result: ProgramCompileResult<ProgramIdentity>,
  context: ClassContext,
): void {
  for (const problem of classProblems(result)) report({ ...problem, source }, context);
}

/** The packet of a record, encoded once per record object. */
function packetEncoder<Program extends object>(
  encode: (record: Program) => Uint8Array,
): (record: Program) => Uint8Array {
  const packets = new WeakMap<Program, Uint8Array>();
  return (record) => {
    let bytes = packets.get(record);
    if (bytes === undefined) {
      bytes = encode(record);
      packets.set(record, bytes);
    }
    return bytes;
  };
}

/** The distinct `ids` no entry names: a program released and admitted again before a flush is still attached. */
function unnamed(ids: readonly number[], entries: readonly Retained[]): number[] {
  const live = new Set(entries.flatMap((entry) => entry.ids));
  return [...new Set(ids)].filter((id) => !live.has(id));
}

export function createClassPolicy<Program extends ProgramIdentity>(
  options: ClassPolicyOptions<Program>,
): ClassPolicy {
  const { encode, strict = false, log, requestFrame, declareVariables } = options;
  const compiler = readingLists(options.compiler);
  const report = createReporter(strict, log);
  // Last packet the registry holds per id; packets owed to it by the next flush (a later one wins).
  const registered = new Map<number, Uint8Array>();
  const pending = new Map<number, Uint8Array>();
  const retained = new Map<string, Retained>();
  const inline = new Map<string, Retained>();
  const retiredInline: number[] = [];
  const packet = packetEncoder(encode);
  let seenGeneration = 0;
  /** The official sheet grew after some retained source was compiled. */
  let stale = false;
  /** Retained sources whose programs changed on a later admission: earlier nodes still hold the old ones. */
  const moved = new Set<string>();
  compiler.onChange?.(() => {
    stale = true;
    requestFrame?.();
  });

  /** Queues the records the registry lacks and returns the distinct ids in class order. */
  const collect = (records: readonly Program[]): number[] => {
    const ids: number[] = [];
    for (const record of records) {
      if (ids.includes(record.programId)) continue;
      ids.push(record.programId);
      const bytes = packet(record);
      if (!sameBytes(pending.get(record.programId) ?? registered.get(record.programId), bytes)) {
        pending.set(record.programId, bytes);
        const names = handedDown(record);
        if (names.length > 0) declareVariables?.(names);
      }
    }
    return ids;
  };

  return {
    report,
    get dirty() {
      return stale;
    },
    prime: (sources) => compiler.prime(sources),
    knows: (source) => retained.has(source),

    admit(source, context) {
      const result = compiler.compileClasses(source);
      reportProblems(report, source, result, context);
      if (retained.size > 0 && result.generation > seenGeneration) stale = true;
      seenGeneration = Math.max(seenGeneration, result.generation);
      const ids = collect(result.records);
      compiler.retain(source);
      const entry = retained.get(source);
      if (entry === undefined) retained.set(source, { count: 1, ids, context });
      else {
        entry.count += 1;
        if (!sameIds(ids, entry.ids)) moved.add(source);
        entry.ids = ids;
      }
      return ids;
    },

    admitInline(source, context) {
      const entry = inline.get(source);
      if (entry !== undefined) {
        entry.count++;
        return entry.ids;
      }
      if (declareVariables !== undefined && source.includes("var(")) {
        declareVariables(variablesIn(source));
      }
      const ids = collect(compiler.compileInline(source));
      inline.set(source, { count: 1, ids, context });
      return ids;
    },

    releaseInline(source) {
      const entry = inline.get(source);
      if (entry === undefined) return;
      if (--entry.count === 0) {
        inline.delete(source);
        retiredInline.push(...entry.ids);
      }
    },

    release(source) {
      compiler.release(source);
      const entry = retained.get(source);
      if (entry === undefined) return;
      entry.count -= 1;
      if (entry.count === 0) retained.delete(source);
    },

    flush(): ClassFlush {
      const changed = new Set(moved);
      moved.clear();
      if (stale) {
        // The official sheet grew: rule order (and defaults) of live programs may have moved.
        for (const [source, entry] of retained) {
          const result = compiler.compileClasses(source);
          reportProblems(report, source, result, entry.context);
          seenGeneration = Math.max(seenGeneration, result.generation);
          const ids = collect(result.records);
          if (!sameIds(ids, entry.ids)) {
            entry.ids = ids;
            changed.add(source);
          }
        }
        stale = false;
        // The sheet may now declare a theme variable that was asked for while it was building.
        declareVariables?.([]);
      }
      const dead = unnamed(
        [...compiler.takeRetired(), ...retiredInline.splice(0)],
        [...retained.values(), ...inline.values()],
      );
      const owed = [...pending];
      for (const [id, bytes] of owed) registered.set(id, bytes);
      pending.clear();
      // Registered first even when retired right away: an attach of this commit may still name it.
      const retire = dead.filter((id) => registered.delete(id));
      return {
        register: registerOperations(owed.map(([, bytes]) => bytes)),
        retire: retireOperations(retire),
        changed,
      };
    },
  };
}
