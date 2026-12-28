/** Official Tailwind v4 `compile()` output to contract records: no scanner, preflight or terminal resolution. */
import { logEvent, logSuppressedFailure } from "../core/logging.ts";
import { at } from "../runtime/indexed.ts";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { atRuleConditions, mapSelectors, UnsupportedError } from "./conditions.ts";
import {
  RECORD_LIMITS,
  RecordContractError,
  validateProgramRecord,
  type Condition,
  type ProgramRecord,
} from "./contract.ts";
import { isProduction } from "../env/env.ts";
import {
  isAsync,
  type BuiltSheet,
  officialCompiler,
  lazyWorkerOfficial,
  workerOfficial,
  type Official,
} from "./official.ts";
import {
  readTree,
  treeOf,
  wireOf,
  walkTree,
  type TreeNode,
  type TreeBlock,
  type TreeRule,
} from "./rule-tree.ts";
import { unescapeIdent, type Specificity } from "./selector.ts";
import {
  isTailwindSnapshot,
  readSnapshotFile,
  snapshotKey,
  writeSnapshotFile,
  type TailwindSnapshot,
} from "./snapshot.ts";
import { startTimer, type Timer } from "../runtime/timers.ts";

export interface TailwindCompilerOptions {
  /** Extra CSS appended after the packaged `theme.css`, e.g. `@theme { --color-brand: #09f; }`. */
  readonly theme?: string;
  /** `@custom-variant <name> (<definition>);` entries, e.g. `{ loud: "&[data-loud]" }`. */
  readonly customVariants?: Readonly<Record<string, string>>;
  /** Soft cap of cached candidates; candidates pinned by `retain` are never evicted. */
  readonly maxCandidates?: number;
  /** Soft cap of cached exact class strings; retained strings are never evicted. */
  readonly maxStrings?: number;
  /**
   * A precompiled stylesheet from `compileTailwindSnapshot`. It is used only when its `key`
   * matches this configuration; any other snapshot is ignored and the sheet is compiled live.
   * With a snapshot the official compiler starts on a worker thread only when a class first misses
   * the snapshot, and such a class never blocks a frame: it renders unstyled, is compiled on the
   * worker, and the sheet repaints when the worker answers (`onChange`). Each such class is logged
   * once as a warning (`sytui.tailwind.uncompiled-class`) so the app can precompile it.
   */
  readonly snapshot?: TailwindSnapshot;
  /**
   * A file the compiler keeps its own snapshot in: it is read at start (used like `snapshot` when
   * its key matches) and rewritten shortly after a run compiled classes the file did not cover, so
   * the next start skips the compile without a build step. Only a file this user alone can write
   * is read. `snapshot`, when given, wins for the read.
   */
  readonly snapshotFile?: string;
}

interface UnsupportedCandidate {
  readonly candidate: string;
  readonly reason: string;
}

interface TailwindCompileResult {
  /** Records of every known, representable candidate, in first-appearance order. */
  readonly records: readonly ProgramRecord[];
  /** Candidates the official compiler emitted no CSS for. */
  readonly unknown: readonly string[];
  /** Candidates with official CSS that the contract cannot represent; never partially registered. */
  readonly unsupported: readonly UnsupportedCandidate[];
  /** Increments whenever the cumulative official stylesheet changes (rule order, defaults). */
  readonly generation: number;
}

interface TailwindCompilerStats {
  readonly candidates: number;
  readonly strings: number;
  readonly generation: number;
  readonly builds: number;
}

export interface TailwindCompiler {
  compileClasses(source: string): TailwindCompileResult;
  /** Batch form of `compileClasses`: one sheet rebuild covers every new token of `sources`. */
  prime(sources: readonly string[]): void;
  /** Inline declaration data serialized by the direct host; never parsed as a stylesheet. */
  compileInline(source: string): readonly ProgramRecord[];
  /** Pins the candidates/programs of `source` against eviction; balanced by `release`. */
  retain(source: string): void;
  release(source: string): void;
  /** Program ids evicted since the last call, for `retire-programs` mutations. */
  takeRetired(): number[];
  /**
   * Calls `listener` after a background build changed what `compileClasses` answers (a class the
   * snapshot lacked resolved); callers re-resolve the class strings they hold. Returns an unsubscribe.
   */
  onChange(listener: () => void): () => void;
  /** The cumulative official CSS of the last build. */
  readonly css: string;
  readonly stylesheet: string;
  readonly stats: TailwindCompilerStats;
}

const COMPILER = "tailwindcss@4.3.5";
/** SyTUI terminal emphasis: Tailwind has no `inverse` or `dim`; the engine lowers these properties. */
const SYTUI_UTILITIES =
  [
  "@utility inverse { text-inverse: inverse; }",
  "@utility dim { text-intensity: dim; }",
  // The route frames are drawn on: terminal cells, or pixels.
  "@custom-variant cell (@media (grid));",
  "@custom-variant pixel (@media not (grid));",
].join("\n");
const UTILITIES = "@layer utilities { @tailwind utilities; }";
const DEFAULT_MAX_CANDIDATES = 1024;
const DEFAULT_MAX_STRINGS = 512;
/** Quiet time after the last uncovered class before the snapshot file is rewritten. */
const SNAPSHOT_SAVE_DELAY_MS = 1000;
/** A run that compiled more distinct tokens than this does not save: the file would cost more than it saves. */
const SNAPSHOT_MAX_TOKENS = 20000;

/** Saves the cumulative sheet, its rule tree and the tokens it was built for. */
type SnapshotStore = (
  candidates: readonly string[],
  css: string,
  tree: readonly TreeNode[],
) => void;

const pendingSaves = new Set<() => void>();
let exitHooked = false;

/** Runs `save` when the process exits unless it ran before; saving is synchronous, as exit requires. */
function saveAtExit(save: () => void): void {
  if (!exitHooked) {
    exitHooked = true;
    process.once("exit", () => pendingSaves.forEach((pending) => pending()));
  }
  pendingSaves.add(save);
}

const CLASS_TOKEN = /\.((?:\\[0-9a-fA-F]{1,6}\s?|\\.|[^\s.#[\]:>+~,()*&\\])+)/gu;

interface Declared {
  readonly property: string;
  readonly value: string;
  readonly important: boolean;
}
interface Branch {
  id: number;
  /** Position of the owning rule in the candidate's rule list, for `ruleOrder` refresh. */
  readonly slot: number;
  readonly selector: string;
  readonly conditions: Condition;
  readonly subject: ProgramRecord["subject"];
  readonly filter: Condition;
  readonly layer: string;
  readonly specificity: Specificity;
  readonly declarations: readonly Declared[];
}
interface RuleRef {
  readonly rule: TreeRule;
  readonly selector: string;
  readonly order: number;
}
type Default = ProgramRecord["customPropertyDefaults"][number];
interface Index {
  readonly tree: readonly TreeNode[];
  readonly byClass: Map<string, RuleRef[]>;
  /** Every official custom-property default of the sheet, in document order. */
  readonly defaults: ReadonlyMap<string, Default>;
  readonly layers: LayerOrder;
}
/** Cascade layers of the sheet: full name per `@layer` block and rank (1 = weakest) per full name. */
interface LayerOrder {
  readonly nameOf: ReadonlyMap<TreeBlock, string>;
  readonly rank: ReadonlyMap<string, number>;
}
interface Entry {
  readonly name: string;
  readonly status: "records" | "unknown" | "unsupported";
  reason: string;
  /** Resolved selectors of the candidate's rules when `branches` were derived. */
  selectors: string[];
  branches: Branch[];
  records: ProgramRecord[];
  generation: number;
  pins: number;
}
interface CachedString {
  readonly retained: { count: number };
  readonly tokens: string[];
  readonly epoch: number;
  readonly generation: number;
  readonly result: TailwindCompileResult;
}

const VAR_REF = /var\(\s*(--[^\s,)]+)/gu;

/** Only the defaults the declarations reference, directly or through other defaults. */
function usedDefaults(
  declared: readonly Declared[],
  defaults: ReadonlyMap<string, Default>,
): Default[] {
  const used = new Set<string>();
  const queue: string[] = [];
  const scan = (text: string): void => {
    for (const match of text.matchAll(VAR_REF)) {
      const name = match[1];
      if (name !== undefined && defaults.has(name) && !used.has(name)) {
        used.add(name);
        queue.push(name);
      }
    }
  };
  for (const declaration of declared) scan(declaration.value);
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    scan(defaults.get(queue[cursor] ?? "")?.value ?? "");
  }
  return [...defaults.values()].filter((entry) => used.has(entry.name));
}

/** Whether a comma outside brackets and parentheses splits the selector into alternatives. */
function isSelectorList(selector: string): boolean {
  let depth = 0;
  for (const char of selector) {
    if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth -= 1;
    else if (char === "," && depth === 0) return true;
  }
  return false;
}

/**
 * The app's theme without its `tailwindcss` imports, whose theme and utilities are already part of
 * the compiled source (there is no preflight). Other files and modules cannot be loaded.
 */
function appTheme(theme: string): string {
  const own = theme
    .replaceAll(/\/\*[\s\S]*?\*\//g, "")
    .replaceAll(/@import\s+(?:url\()?["']tailwindcss(?:\/[\w.-]+)?["']\)?[^;]*;/g, "");
  const unsupported = /@(?:import|plugin|config)\s[^;{]*/.exec(own);
  if (unsupported !== null) {
    throw new RangeError(
      `tailwind.theme cannot use "${unsupported[0].trim()}": only tailwindcss can be imported`,
    );
  }
  return own;
}

function resolveSelector(rule: TreeRule): string {
  const parent = rule.parent;
  if (parent?.type !== "rule") return rule.selector;
  const outer = resolveSelector(parent);
  if (isSelectorList(outer) || isSelectorList(rule.selector)) return rule.selector;
  return rule.selector.includes("&")
    ? rule.selector.replaceAll("&", outer)
    : `${outer} ${rule.selector}`;
}

function hasClassRule(block: TreeBlock): boolean {
  return block.nodes.some(
    (node) =>
      (node.type === "rule" && node.selector.includes(".")) ||
      (node.type === "atrule" && node.name !== "layer" && hasClassRule(node)),
  );
}

/** CSS Cascade 5: layers rank by first appearance; a layer's own rules outrank its nested layers. */
function layerOrder(tree: readonly TreeNode[]): LayerOrder {
  const nameOf = new Map<TreeBlock, string>();
  const children = new Map<string, string[]>([["", []]]);
  let anonymous = 0;
  const declare = (parent: string, path: string): string => {
    let full = parent;
    for (const part of path.split(".")) {
      const next = full === "" ? part : `${full}.${part}`;
      if (!children.has(next)) {
        children.set(next, []);
        children.get(full)?.push(next);
      }
      full = next;
    }
    return full;
  };
  const visit = (nodes: readonly TreeNode[], parent: string): void => {
    for (const node of nodes) {
      if (node.type === "decl") continue;
      if (node.type !== "atrule" || node.name !== "layer") {
        visit(node.nodes, parent);
        continue;
      }
      const names = node.params.split(",").map((name) => name.trim());
      if (node.nodes.length === 0) for (const name of names) declare(parent, name);
      else {
        const full = declare(parent, names[0] === "" ? `(anonymous-${++anonymous})` : at(names, 0));
        nameOf.set(node, full);
        visit(node.nodes, full);
      }
    }
  };
  visit(tree, "");
  const rank = new Map<string, number>();
  const number = (name: string): void => {
    for (const child of children.get(name) ?? []) number(child);
    if (name !== "") rank.set(name, rank.size + 1);
  };
  number("");
  // A sheet whose classes all sit in one layer (Tailwind's own utilities) has nothing to order.
  const styled = new Set(
    [...nameOf].filter(([block]) => hasClassRule(block)).map(([, name]) => name),
  );
  if (styled.size < 2) rank.clear();
  return { nameOf, rank };
}

/**
 * The engine compares specificity before rule order and knows only layered against unlayered, so the
 * layer's rank travels in the high byte of the id count (which the contract bounds at 65535).
 */
function layeredSpecificity(
  { rank }: LayerOrder,
  layer: string,
  important: boolean,
  [ids, classes, types]: Specificity,
): Specificity {
  const own = rank.get(layer);
  if (own === undefined || rank.size > 254) return [ids, classes, types];
  return [(important ? rank.size + 1 - own : own) * 256 + Math.min(ids, 255), classes, types];
}

/** Whether an at-rule other than `@layer` encloses the rule (`:root` inside `@media` is not a constant). */
function conditional(rule: TreeRule): boolean {
  for (let p: TreeBlock | undefined = rule.parent; p !== undefined; p = p.parent)
    if (p.type === "atrule" && p.name !== "layer") return true;
  return false;
}

const ROOT_SELECTORS = new Set([":root", ":host", ":root, :host", "html"]);

/** Official emitted order = document pre-order over every rule, exactly as postcss walks it. */
function buildIndex(tree: readonly TreeNode[]): Index {
  const byClass = new Map<string, RuleRef[]>();
  let order = 0;
  const defaults = new Map<string, Default>();
  walkTree(tree, (node) => {
    if (node.type !== "rule") return;
    const ref: RuleRef = { rule: node, selector: resolveSelector(node), order: order++ };
    for (const match of ref.selector.matchAll(CLASS_TOKEN)) {
      const name = unescapeIdent(at(match, 1));
      const list = byClass.get(name);
      if (list === undefined) byClass.set(name, [ref]);
      else if (list[list.length - 1] !== ref) list.push(ref);
    }
  });
  walkTree(tree, (node) => {
    if (node.type === "rule" && ROOT_SELECTORS.has(node.selector) && node.parent?.type !== "rule" && !conditional(node)) {
      walkTree(node.nodes, (d) => {
        if (d.type === "decl" && d.prop.startsWith("--"))
          defaults.set(d.prop, { name: d.prop, value: d.value, inherits: true });
      });
    }
  });
  walkTree(tree, (node) => {
    if (node.type !== "atrule" || node.name !== "property") return;
    let value = "initial";
    let inherits = false;
    walkTree(node.nodes, (d) => {
      if (d.type !== "decl") return;
      if (d.prop === "initial-value") value = d.value;
      if (d.prop === "inherits") inherits = d.value === "true";
    });
    defaults.set(node.params, { name: node.params, value, inherits });
  });
  if (defaults.size > RECORD_LIMITS.defaults)
    throw new RecordContractError("tailwind_record.limit");
  return { tree, byClass, defaults, layers: layerOrder(tree) };
}

/** The index of `css`, from its stored rule tree when the snapshot carries one, else parsed. */
function indexOfSheet(css: string, tree?: readonly unknown[]): Index {
  if (tree !== undefined) {
    try {
      return buildIndex(readTree(tree));
    } catch (error: unknown) {
      // The sheet is still good: parsing it gives the same index.
      logSuppressedFailure("sytui.tailwind.snapshot-tree-unreadable", error);
    }
  }
  return buildIndex(treeOf(css));
}

interface Walk {
  readonly extra: readonly Condition[];
  readonly layer: string;
}

/** Enclosing at-rules of a rule, innermost first, as the cascade reads them outward. */
function enclosing(rule: TreeRule, layers: LayerOrder): Walk {
  const extra: Condition[] = [];
  let layer = "";
  for (let p: TreeBlock | undefined = rule.parent; p !== undefined; p = p.parent) {
    if (p.type !== "atrule") continue;
    if (p.name === "layer") layer ||= layers.nameOf.get(p) ?? p.params;
    else extra.push(...atRuleConditions(p.name, p.params));
  }
  return { extra, layer };
}

/** One unusable rule is reported and skipped; the candidate's other rules still apply, as in CSS. */
function derive(
  name: string,
  refs: RuleRef[],
  nextId: () => number,
  reuse: Branch[],
  layers: LayerOrder,
): { branches: Branch[]; refused: string[] } {
  const branches: Branch[] = [];
  const refused: string[] = [];
  const attempt = (work: () => void): void => {
    try {
      work();
    } catch (error) {
      if (!(error instanceof UnsupportedError)) throw error;
      refused.push(error.message);
    }
  };
  refs.forEach((ref, slot) => attempt(() => {
    const { mapped: all, refused: skipped } = mapSelectors(ref.selector, name);
    refused.push(...skipped);
    const outer = enclosing(ref.rule, layers);
    for (const mapped of all) {
    const emit = (node: TreeBlock, walk: Walk): void => {
      const declarations: Declared[] = [];
      for (const child of node.nodes) {
        if (child.type === "decl") {
          declarations.push({
            property: child.prop,
            value: child.value,
            important: child.important,
          });
        }
      }
      if (declarations.length > 0) {
        branches.push({
          id: reuse[branches.length]?.id ?? nextId(),
          slot,
          selector: ref.rule.selector,
          conditions: { kind: "and", children: [...mapped.conditions, ...walk.extra] },
          subject: mapped.subject,
          filter: { kind: "and", children: mapped.filter },
          layer: walk.layer,
          specificity: mapped.specificity,
          declarations,
        });
      }
      for (const child of node.nodes) {
        if (child.type !== "atrule") continue;
        if (child.name === "layer") {
          const layer = layers.nameOf.get(child) ?? child.params;
          emit(child, { extra: walk.extra, layer });
        } else {
          const extra = [...atRuleConditions(child.name, child.params), ...walk.extra];
          emit(child, { extra, layer: walk.layer });
        }
      }
    };
    emit(ref.rule, outer);
    }
  }));
  return { branches, refused };
}

function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 8);
}

class Session implements TailwindCompiler {
  readonly stylesheet: string;
  private official: Official;
  private spare: Promise<void> | undefined;
  private spareReady: Official | undefined;
  private readonly makeSpare: () => Promise<Official>;
  /** Tokens a precompiled sheet already covers; the official compiler must be seeded with them. */
  private readonly base: readonly string[];
  private readonly baseTokens: ReadonlySet<string>;
  private unseeded: boolean;
  /** Classes a background build was asked for and has not answered: they render unstyled meanwhile. */
  private readonly pending = new Set<string>();
  private queued: string[] = [];
  private inflight = false;
  private readonly listeners = new Set<() => void>();
  private built = 0;
  private readonly maxCandidates: number;
  private readonly maxStrings: number;
  private readonly candidates = new Map<string, Entry>();
  private readonly strings = new Map<string, CachedString>();
  private readonly retired: number[] = [];
  private index: Index = {
    tree: [],
    byClass: new Map(),
    defaults: new Map(),
    layers: { nameOf: new Map(), rank: new Map() },
  };
  private sheet = "";
  private generation = 0;
  private builds = 0;
  private epoch = 0;
  private lastId = 0;
  private readonly store: SnapshotStore | undefined;
  private saveTimer: Timer | undefined;

  constructor(
    official: Official,
    makeSpare: () => Promise<Official>,
    stylesheet: string,
    maxCandidates: number,
    maxStrings: number,
    snapshot?: TailwindSnapshot,
    store?: SnapshotStore,
  ) {
    this.store = store;
    this.official = official;
    this.makeSpare = makeSpare;
    this.stylesheet = stylesheet;
    this.maxCandidates = maxCandidates;
    this.maxStrings = maxStrings;
    this.base = snapshot?.candidates ?? [];
    this.baseTokens = new Set(this.base);
    this.unseeded = snapshot !== undefined;
    if (snapshot !== undefined) {
      this.sheet = snapshot.css;
      this.index = indexOfSheet(snapshot.css, snapshot.tree);
      this.generation = 1;
    }
  }

  get css(): string {
    return this.sheet;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get stats(): TailwindCompilerStats {
    return {
      candidates: this.candidates.size,
      strings: this.strings.size,
      generation: this.generation,
      builds: this.builds,
    };
  }

  private nextId = (): number => ++this.lastId;

  private hold(name: string, status: Entry["status"], reason = ""): Entry {
    return {
      name,
      status,
      reason,
      selectors: [],
      branches: [],
      records: [],
      generation: this.generation,
      pins: 0,
    };
  }

  private materialize(entry: Entry): void {
    const refs = this.index.byClass.get(entry.name) ?? [];
    entry.records = entry.branches.map((b) => ({
      programId: b.id,
      origin: "class",
      candidate: entry.name,
      declarations: b.declarations.map((d) => ({
        property: d.property,
        value: d.value,
        important: d.important,
        cssLayer: b.layer,
        specificity: layeredSpecificity(this.index.layers, b.layer, d.important, b.specificity),
        ruleOrder: at(refs, b.slot).order,
      })),
      conditions: b.conditions,
      subject: b.subject,
      filter: b.filter,
      customPropertyDefaults: usedDefaults(b.declarations, this.index.defaults),
      source: { compiler: COMPILER, stylesheet: this.stylesheet, selector: b.selector },
    }));
    entry.generation = this.generation;
  }

  private build(name: string, previous?: Entry): Entry {
    const refs = this.index.byClass.get(name);
    if (refs === undefined) return this.hold(name, "unknown");
    let entry: Entry;
    try {
      const { branches, refused } = derive(
        name,
        refs,
        this.nextId,
        previous?.branches ?? [],
        this.index.layers,
      );
      // Official rules that only mention the class as a group/peer marker are not CSS for it.
      const empty = refused.length > 0 ? "unsupported" : "unknown";
      entry = this.hold(name, branches.length === 0 ? empty : "records", refused.join("; "));
      entry.branches = branches;
      entry.selectors = refs.map((r) => r.selector);
      this.materialize(entry);
      for (const record of entry.records) validateProgramRecord(record);
    } catch (error) {
      if (error instanceof UnsupportedError) entry = this.hold(name, "unsupported", error.message);
      else if (error instanceof RecordContractError)
        entry = this.hold(name, "unsupported", error.code);
      else throw error;
    }
    for (const stale of previous?.branches.slice(entry.branches.length) ?? []) {
      this.retired.push(stale.id);
    }
    return entry;
  }

  /** Rule order and defaults are properties of the cumulative sheet; ids and conditions are not. */
  private refresh(entry: Entry): Entry {
    if (entry.status !== "records") return entry;
    const refs = this.index.byClass.get(entry.name) ?? [];
    if (
      refs.length === entry.selectors.length &&
      refs.every((r, i) => r.selector === entry.selectors[i])
    ) {
      this.materialize(entry);
      return entry;
    }
    const next = this.build(entry.name, entry);
    next.pins = entry.pins;
    return next;
  }

  private evict(): void {
    for (const [name, entry] of this.candidates) {
      if (this.candidates.size <= this.maxCandidates) break;
      if (entry.pins > 0) continue;
      this.candidates.delete(name);
      for (const b of entry.branches) this.retired.push(b.id);
      this.epoch++;
    }
    for (const [source, cached] of this.strings) {
      if (this.strings.size <= this.maxStrings) break;
      if (cached.retained.count === 0) this.strings.delete(source);
    }
  }

  /** Whether the sheet already answers for `name`: a cached entry or a precompiled token. */
  private isKnown(name: string): boolean {
    return this.candidates.has(name) || this.baseTokens.has(name) || this.pending.has(name);
  }

  private touch(name: string, entry: Entry): void {
    this.candidates.delete(name);
    this.candidates.set(name, entry);
  }

  /**
   * Tailwind's `build` is cumulative and cannot forget candidates, so the cost of every build grows
   * with all candidates ever seen. A spare official compiler is prepared off the commit path and,
   * once the cumulative set has doubled past the live set, swapped in seeded with live candidates.
   */
  private async prepareSpare(): Promise<void> {
    try {
      this.spareReady = await this.makeSpare();
    } catch (error: unknown) {
      // The live compiler keeps serving; the next rebuild retries the spare.
      logSuppressedFailure("sytui.tailwind.spare-failed", error);
      this.spare = undefined;
    }
  }

  /**
   * Every token in the candidates (or the precompiled base) is built into the sheet, so listing
   * them is exact; tokens evicted from the cache stay in the sheet and are simply recompiled once.
   * The save runs after a quiet moment, or at exit for a run that ends sooner.
   */
  private saveSoon(): void {
    if (this.store === undefined || this.saveTimer !== undefined) return;
    this.saveTimer = startTimer(this.save, SNAPSHOT_SAVE_DELAY_MS, { unref: true });
    saveAtExit(this.save);
  }

  private readonly save = (): void => {
    this.saveTimer?.cancel();
    this.saveTimer = undefined;
    pendingSaves.delete(this.save);
    const tokens = new Set([...this.base, ...this.candidates.keys()]);
    if (tokens.size <= SNAPSHOT_MAX_TOKENS) this.store?.([...tokens], this.sheet, this.index.tree);
  };

  /** Counts the build and picks what the official compiler is asked for: `fresh`, plus a reseed after a swap. */
  private prepareBatch(fresh: string[]): string[] {
    this.builds++;
    this.saveSoon();
    let batch = fresh;
    let reseed = this.unseeded;
    if (this.spareReady !== undefined) {
      if (isAsync(this.official)) this.official.close();
      this.official = this.spareReady;
      this.spareReady = undefined;
      this.spare = undefined;
      this.built = 0;
      reseed = true;
    }
    if (reseed) {
      this.unseeded = false;
      batch = [...fresh, ...this.base];
      for (const [name, entry] of this.candidates) {
        if (entry.status !== "unknown") batch.push(name);
      }
    }
    return batch;
  }

  private afterBatch(batch: readonly string[]): void {
    this.built += batch.length - this.base.length;
    if (
      this.spare === undefined &&
      this.built > 2 * Math.max(this.maxCandidates, this.candidates.size)
    ) {
      this.spare = this.prepareSpare();
    }
  }

  private adopt(next: string): void {
    if (next === this.sheet) return;
    this.sheet = next;
    this.index = indexOfSheet(next);
    this.generation++;
  }

  /** In-process compilers build here and now; a worker answers later (`land`) and the frame goes on. */
  private rebuildSheet(fresh: string[]): void {
    if (isAsync(this.official)) {
      for (const token of fresh) {
        if (this.pending.has(token)) continue;
        this.pending.add(token);
        this.queued.push(token);
      }
      this.pump();
      return;
    }
    const batch = this.prepareBatch(fresh);
    if (isAsync(this.official)) throw new TypeError("the spare compiler must match the live one");
    const next = this.official.build(batch);
    this.afterBatch(batch);
    this.adopt(next);
  }

  /** Sends the queued classes to the worker, one build in flight; the rest wait for its answer. */
  private pump(): void {
    if (this.inflight || this.queued.length === 0) return;
    const sent = this.queued.splice(0);
    const batch = this.prepareBatch(sent);
    const official = this.official;
    if (!isAsync(official)) throw new TypeError("the spare compiler must match the live one");
    this.inflight = true;
    this.afterBatch(batch);
    void official.buildAsync(batch).then(
      (sheet) => this.land(sheet, sent),
      (error: unknown) => this.abandon(sent, error),
    );
  }

  private settle(sent: readonly string[], resolve: (token: string) => Entry): void {
    this.inflight = false;
    for (const token of sent) {
      this.pending.delete(token);
      const entry = resolve(token);
      this.touch(token, entry);
      // A string retained while the class was pending pinned nothing for it yet.
      for (const cached of this.strings.values()) {
        if (cached.retained.count > 0 && cached.tokens.includes(token)) entry.pins++;
      }
    }
    this.generation++;
    for (const listener of this.listeners) listener();
    this.pump();
  }

  private land({ css, tree }: BuiltSheet, sent: readonly string[]): void {
    try {
      const index = indexOfSheet(css, tree);
      this.sheet = css;
      this.index = index;
    } catch (error: unknown) {
      this.abandon(sent, error);
      return;
    }
    this.settle(sent, (token) => {
      const entry = this.build(token);
      // A class with CSS the snapshot lacked: the app should precompile it.
      if (entry.status === "records" && !isProduction()) {
        logEvent("warn", "sytui.tailwind.uncompiled-class", {
          token,
          reason:
            "the class is not in the precompiled Tailwind snapshot, so its first frame drew without it",
          remedy:
            "add it to the classes passed to compileTailwindSnapshot, or set tailwind.snapshotFile",
        });
      }
      return entry;
    });
  }

  /** The worker cannot answer: the classes it held stay unstyled and are reported as unknown. */
  private abandon(sent: readonly string[], error: unknown): void {
    logSuppressedFailure("sytui.tailwind.worker-build-failed", error);
    const rest = this.queued.splice(0);
    for (const token of rest) this.pending.add(token);
    this.settle([...sent, ...rest], (token) => this.hold(token, "unknown"));
  }

  private cached(source: string): CachedString | undefined {
    const hit = this.strings.get(source);
    if (hit === undefined || hit.generation !== this.generation || hit.epoch !== this.epoch) {
      return undefined;
    }
    this.strings.delete(source);
    this.strings.set(source, hit);
    for (const token of hit.tokens) {
      const entry = this.candidates.get(token);
      if (entry !== undefined) this.touch(token, entry);
    }
    return hit;
  }

  compileInline(source: string): readonly ProgramRecord[] {
    const declarations: unknown = JSON.parse(source);
    if (!Array.isArray(declarations)) throw new TypeError("inline declarations must be a list");
    if (declarations.length > RECORD_LIMITS.declarations)
      throw new RecordContractError("tailwind_record.limit");
    return declarations.map((entry: unknown) => {
      if (typeof entry !== "object" || entry === null)
        throw new TypeError("invalid inline declaration");
      const declaration: { readonly property?: unknown; readonly value?: unknown } = entry;
      return validateProgramRecord({
        programId: this.nextId(),
        origin: "inline",
        candidate: `style.${String(declaration.property)}`,
        declarations: [
          {
            property: declaration.property,
            value: declaration.value,
            important: false,
            cssLayer: "",
            specificity: [0, 0, 0],
            ruleOrder: 0,
          },
        ],
        conditions: { kind: "and", children: [] },
        subject: "self",
        filter: { kind: "and", children: [] },
        customPropertyDefaults: [],
        source: { compiler: COMPILER, stylesheet: this.stylesheet, selector: "" },
      });
    });
  }

  prime(sources: readonly string[]): void {
    const fresh = new Set<string>();
    for (const source of sources) {
      for (const token of source.split(/\s+/u)) {
        if (token !== "" && !this.isKnown(token)) fresh.add(token);
      }
    }
    if (fresh.size === 0) return;
    this.rebuildSheet([...fresh]);
    for (const token of fresh) {
      if (!this.pending.has(token)) this.touch(token, this.build(token));
    }
  }

  compileClasses(source: string): TailwindCompileResult {
    const hit = this.cached(source);
    if (hit !== undefined) return hit.result;
    this.evict();
    const tokens = [...new Set(source.split(/\s+/u).filter((t) => t !== ""))];
    const fresh = tokens.filter((t) => !this.isKnown(t));
    if (fresh.length > 0) this.rebuildSheet(fresh);
    const records: ProgramRecord[] = [];
    const unknown: string[] = [];
    const unsupported: UnsupportedCandidate[] = [];
    for (const token of tokens) {
      if (this.pending.has(token)) continue;
      const known = this.candidates.get(token);
      let entry: Entry;
      if (known === undefined) entry = this.build(token);
      else entry = known.generation === this.generation ? known : this.refresh(known);
      this.touch(token, entry);
      if (entry.status === "unknown") unknown.push(token);
      else if (entry.status === "unsupported") {
        unsupported.push({ candidate: token, reason: entry.reason });
      } else {
        records.push(...entry.records);
        if (entry.reason !== "") unsupported.push({ candidate: token, reason: entry.reason });
      }
    }
    const generation = this.generation;
    const result: TailwindCompileResult = { records, unknown, unsupported, generation };
    const retained = this.strings.get(source)?.retained ?? { count: 0 };
    this.strings.delete(source);
    this.strings.set(source, { retained, tokens, epoch: this.epoch, generation, result });
    return result;
  }

  retain(source: string): void {
    this.compileClasses(source);
    const cached = this.strings.get(source);
    if (cached === undefined || cached.retained.count++ > 0) return;
    for (const token of cached.tokens) {
      const entry = this.candidates.get(token);
      if (entry !== undefined) entry.pins++;
    }
  }

  release(source: string): void {
    const cached = this.strings.get(source);
    if (cached === undefined || cached.retained.count === 0) {
      throw new RangeError("release without a matching retain");
    }
    if (--cached.retained.count > 0) return;
    for (const token of cached.tokens) {
      const entry = this.candidates.get(token);
      if (entry !== undefined) entry.pins--;
    }
  }

  takeRetired(): number[] {
    return this.retired.splice(0);
  }
}

/** The complete CSS source and its provenance label for `options`; the snapshot key hashes it. */
export function tailwindSource(options: TailwindCompilerOptions): {
  readonly source: string;
  readonly stylesheet: string;
  readonly key: string;
} {
  const themeCss = readFileSync(
    createRequire(import.meta.url).resolve("tailwindcss/theme.css"),
    "utf8",
  );
  const variants = Object.entries(options.customVariants ?? {})
    .map(([name, definition]) => `@custom-variant ${name} (${definition});`)
    .join("\n");
  const extras = [appTheme(options.theme ?? ""), variants].filter((part) => part !== "");
  const stylesheet = [
    "theme.css",
    ...(options.theme === undefined ? [] : [`theme[${hash(options.theme)}]`]),
    ...(variants === "" ? [] : [`variants[${hash(variants)}]`]),
    UTILITIES,
  ].join(" + ");
  const source = [themeCss, SYTUI_UTILITIES, ...extras, UTILITIES].join("\n");
  return { source, stylesheet, key: snapshotKey(COMPILER, source) };
}

/** The worker-backed compiler for a matching snapshot, or undefined to compile live. */
function snapshotSession(
  snapshot: TailwindSnapshot | undefined,
  bounds: readonly [number, number],
  { source, stylesheet, key }: ReturnType<typeof tailwindSource>,
  store: SnapshotStore | undefined,
): Session | undefined {
  if (!isTailwindSnapshot(snapshot) || snapshot.key !== key) return undefined;
  const official = lazyWorkerOfficial(source);
  try {
    return new Session(
      official,
      () => Promise.resolve(workerOfficial(source)),
      stylesheet,
      bounds[0],
      bounds[1],
      snapshot,
      store,
    );
  } catch (error: unknown) {
    // The snapshot cannot serve: the live compiler below produces the same records.
    official.close?.();
    logSuppressedFailure("sytui.tailwind.snapshot-unavailable", error);
    return undefined;
  }
}

export async function createTailwindCompiler(
  options: TailwindCompilerOptions = {},
): Promise<TailwindCompiler> {
  const maxCandidates = options.maxCandidates ?? DEFAULT_MAX_CANDIDATES;
  const maxStrings = options.maxStrings ?? DEFAULT_MAX_STRINGS;
  if (
    !Number.isInteger(maxCandidates) ||
    maxCandidates < 1 ||
    !Number.isInteger(maxStrings) ||
    maxStrings < 1
  ) {
    throw new RangeError("Tailwind cache bounds must be positive integers");
  }
  const built = tailwindSource(options);
  const { snapshotFile } = options;
  const store: SnapshotStore | undefined =
    snapshotFile === undefined
      ? undefined
      : (candidates, css, tree) =>
          writeSnapshotFile(snapshotFile, {
            format: 1,
            key: built.key,
            candidates,
            css,
            tree: wireOf(tree),
          });
  const snapshot =
    options.snapshot ?? (snapshotFile === undefined ? undefined : readSnapshotFile(snapshotFile));
  const warm = snapshotSession(snapshot, [maxCandidates, maxStrings], built, store);
  if (warm !== undefined) return warm;
  const { source, stylesheet } = built;
  return new Session(
    await officialCompiler(source),
    () => officialCompiler(source),
    stylesheet,
    maxCandidates,
    maxStrings,
    undefined,
    store,
  );
}
