import {
  decodeSliceMutationCommit,
  type SliceHandle,
  type SliceMutation,
} from "../../src/jsx/index.ts";
import {
  createClassPolicy,
  createDirectRoot,
  type ProgramCompiler,
  type ClassPolicy,
  type DirectCommit,
  type DirectRoot,
  type InteractionGraph,
} from "../../src/react/index.ts";

export interface DirectHarness {
  readonly root: DirectRoot;
  readonly errors: unknown[];
  /** Takes the pending commit; null when React changed nothing. */
  take(): DirectCommit | null;
  /** Readable op lines; nodes are named n1, n2, ... by first appearance, stable across commits. */
  lines(commit: DirectCommit | null): string[];
}

export function createHarness(
  options: {
    classPolicy?: ClassPolicy;
    interactionGraph?: InteractionGraph;
    fitHeight?: boolean;
    ascii?: () => boolean;
    preflight?: boolean;
  } = {},
): DirectHarness {
  let node = 1n;
  let transaction = 1n;
  const errors: unknown[] = [];
  const root = createDirectRoot({
    nodeAllocator: { next: (): SliceHandle => ({ session: 1n, node: node++, generation: 1n }) },
    transactionAllocator: { allocate: (): bigint => transaction++ },
    onError: (error) => errors.push(error),
    ...options,
  });
  const names = new Map<bigint, string>();
  const name = (handle: SliceHandle): string => {
    let label = names.get(handle.node);
    if (label === undefined) {
      label = `n${String(names.size + 1)}`;
      names.set(handle.node, label);
    }
    return label;
  };
  return {
    root,
    errors,
    take: () => {
      const commit = root.take();
      root.sent();
      // Name nodes when they are created, so later commits read the same labels.
      if (commit !== null) {
        for (const op of decode(commit)) {
          if (op.kind === "create-root" || op.kind === "create-view" || op.kind === "create-text") {
            name(op.handle);
          }
        }
      }
      return commit;
    },
    lines: (commit) => describe(decode(commit), name),
  };
}

export function decode(commit: DirectCommit | null): readonly SliceMutation[] {
  if (commit === null) throw new Error("expected a commit");
  return decodeSliceMutationCommit(commit.encoded).operations;
}

function mirrorNode(handle: SliceHandle): string {
  return `#${String(handle.node)}`;
}

function value(property: Extract<SliceMutation, { kind: "set-property" }>["value"]): string {
  switch (property.kind) {
    case "bool":
    case "integer":
    case "text":
      return String(property.value);
    case "bytes":
    case "gradient":
    case "shadow":
    default:
      return property.kind;
  }
}

function describe(
  operations: readonly SliceMutation[],
  node: (handle: SliceHandle) => string,
): string[] {
  return operations.map((op) => {
    switch (op.kind) {
      case "create-root":
        return `create-root ${node(op.handle)}`;
      case "create-view":
        return `create-view ${node(op.handle)} in ${node(op.parent)}`;
      case "create-text":
        return `create-text ${node(op.handle)} in ${node(op.parent)} ${JSON.stringify(op.text)}`;
      case "set-text":
        return `set-text ${node(op.handle)} ${JSON.stringify(op.text)}`;
      case "register-programs":
        return `register ${op.programs.map((packet) => new TextDecoder().decode(packet)).join(",")}`;
      case "attach-programs":
        return `attach ${node(op.handle)} [${op.programIds.join(",")}] scope ${String(op.themeScopeId)}`;
      case "retire-programs":
        return `retire ${op.programIds.join(",")}`;
      case "set-theme-scope":
        return `scope ${String(op.scopeId)} in ${String(op.parentScopeId)} {${op.variables
          .map(([name, text]) => `${name}=${text}`)
          .join(";")}}`;
      case "remove-theme-scope":
        return `unscope ${String(op.scopeId)}`;
      case "set-property":
        return `prop ${node(op.handle)} ${op.name}=${value(op.value)}`;
      case "remove-property":
        return `unprop ${node(op.handle)} ${op.name}`;
      case "append":
        return `append ${node(op.child)} to ${node(op.parent)}`;
      case "insert-before":
        return `insert ${node(op.child)} in ${node(op.parent)} before ${node(op.before)}`;
      case "remove":
        return `remove ${node(op.child)} from ${node(op.parent)}`;
      case "delete":
        return `delete ${node(op.handle)}`;
      case "commit":
        return `commit ${String(op.transaction)}`;
      case "callback-token":
      case "delete-text":
      case "insert-text":
      case "remove-style":
      case "set-custom-paint":
      case "set-style-classes":
      case "set-style":
      case "set-style-authoring":
      case "set-style-authoring-theme":
      case "set-style-parameter":
      default:
        return op.kind;
    }
  });
}

export class MirrorTree {
  readonly #nodes = new Map<
    string,
    {
      kind: string;
      text: string | null;
      classes: string;
      children: string[];
      parent: string | null;
      properties: Map<string, string>;
    }
  >();
  #root: string | null = null;

  apply(operations: readonly SliceMutation[]): void {
    for (const op of operations) {
      switch (op.kind) {
        case "create-root":
          this.#root = mirrorNode(op.handle);
          this.#nodes.set(this.#root, {
            kind: "root",
            text: null,
            classes: "",
            children: [],
            parent: null,
            properties: new Map(),
          });
          break;
        case "create-view":
        case "create-text":
          this.#nodes.set(mirrorNode(op.handle), {
            kind: op.kind === "create-view" ? "view" : "text",
            text: op.kind === "create-text" ? op.text : null,
            classes: "",
            children: [],
            parent: null,
            properties: new Map(),
          });
          this.#link(op.parent, op.handle, null);
          break;
        case "set-text":
          this.#get(op.handle).text = op.text;
          break;
        case "attach-programs":
          this.#get(op.handle).classes = op.programIds.join("+");
          break;
        case "append":
          this.#link(op.parent, op.child, null);
          break;
        case "insert-before":
          this.#link(op.parent, op.child, op.before);
          break;
        case "remove":
          this.#unlink(op.child);
          break;
        case "delete":
          this.#nodes.delete(mirrorNode(op.handle));
          break;
        case "set-property":
          this.#get(op.handle).properties.set(op.name, value(op.value));
          break;
        case "remove-property":
          this.#get(op.handle).properties.delete(op.name);
          break;
        case "callback-token":
        case "commit":
        case "delete-text":
        case "register-programs":
        case "retire-programs":
        case "set-theme-scope":
        case "remove-theme-scope":
        case "set-style-classes":
        case "insert-text":
        case "remove-style":
        case "set-custom-paint":
        case "set-style":
        case "set-style-authoring":
        case "set-style-authoring-theme":
        case "set-style-parameter":
          break;
      }
    }
  }

  /** Every node of the tree with its properties, in the order of `dump`. */
  properties(): readonly (readonly [string, Readonly<Record<string, string>>])[] {
    const walk = (key: string): (readonly [string, Readonly<Record<string, string>>])[] => {
      const entry = this.#nodes.get(key);
      if (entry === undefined) throw new Error(`dangling node ${key}`);
      const names = [...entry.properties].toSorted(([a], [b]) => a.localeCompare(b));
      return [[key, Object.fromEntries(names)], ...entry.children.flatMap(walk)];
    };
    return this.#root === null ? [] : walk(this.#root);
  }

  dump(): string {
    const walk = (key: string): string => {
      const entry = this.#nodes.get(key);
      if (entry === undefined) throw new Error(`dangling node ${key}`);
      const label = entry.kind === "text" ? `text(${JSON.stringify(entry.text)})` : entry.kind;
      const classes = entry.classes === "" ? "" : `.${entry.classes}`;
      const children = entry.kind === "text" ? "" : `[${entry.children.map(walk).join(",")}]`;
      return `${label}${classes}${children}`;
    };
    if (this.#root === null) throw new Error("no root");
    return walk(this.#root);
  }

  #get(handle: SliceHandle): {
    text: string | null;
    classes: string;
    readonly properties: Map<string, string>;
  } {
    const entry = this.#nodes.get(mirrorNode(handle));
    if (entry === undefined) throw new Error(`unknown node ${mirrorNode(handle)}`);
    return entry;
  }

  #unlink(handle: SliceHandle): void {
    const key = mirrorNode(handle);
    const entry = this.#nodes.get(key);
    if (entry === undefined) throw new Error(`unknown node ${key}`);
    if (entry.parent === null) return;
    const parent = this.#nodes.get(entry.parent);
    if (parent !== undefined) parent.children = parent.children.filter((child) => child !== key);
    entry.parent = null;
  }

  #link(parent: SliceHandle, child: SliceHandle, before: SliceHandle | null): void {
    this.#unlink(child);
    const parentKey = mirrorNode(parent);
    const target = this.#nodes.get(parentKey);
    const entry = this.#nodes.get(mirrorNode(child));
    if (target === undefined || entry === undefined) throw new Error("link on a missing node");
    const index = before === null ? -1 : target.children.indexOf(mirrorNode(before));
    if (before !== null && index < 0) throw new Error("insert before a node that is not a child");
    if (index < 0) target.children.push(mirrorNode(child));
    else target.children.splice(index, 0, mirrorNode(child));
    entry.parent = parentKey;
  }
}

export interface ScriptedProgram {
  readonly programId: number;
  readonly candidate: string;
}

const UNKNOWN = new Set(["bogus"]);
const UNREPRESENTABLE = new Map([["mono:nope", "unknown mono utility"]]);

/**
 * A compiler double: one program per supported candidate (id = first-seen order from 1), `bogus`
 * unknown, `mono:nope` unrepresentable. Its packets are the candidate text, so op lines stay readable.
 */
export function scriptedCompiler(): {
  readonly compiler: ProgramCompiler<ScriptedProgram>;
  readonly compiled: string[];
  readonly primed: (readonly string[])[];
  readonly retained: string[];
  readonly released: string[];
  readonly retired: number[];
  readonly id: (candidate: string) => number;
} {
  const compiled: string[] = [];
  const primed: (readonly string[])[] = [];
  const retained: string[] = [];
  const released: string[] = [];
  const retired: number[] = [];
  const ids = new Map<string, number>();
  const id = (candidate: string): number => {
    let known = ids.get(candidate);
    if (known === undefined) {
      known = ids.size + 1;
      ids.set(candidate, known);
    }
    return known;
  };
  const compiler: ProgramCompiler<ScriptedProgram> = {
    prime: (sources) => void primed.push(sources),
    compileClasses(source) {
      compiled.push(source);
      const tokens = source.split(" ").filter((token) => token !== "");
      return {
        records: tokens
          .filter((token) => !UNKNOWN.has(token) && !UNREPRESENTABLE.has(token))
          .map((candidate) => ({ programId: id(candidate), candidate })),
        unknown: tokens.filter((token) => UNKNOWN.has(token)),
        unsupported: tokens.flatMap((candidate) => {
          const reason = UNREPRESENTABLE.get(candidate);
          return reason === undefined ? [] : [{ candidate, reason }];
        }),
        generation: 1,
      };
    },
    compileInline(source) {
      return [{ programId: id(`style:${source}`), candidate: `style:${source}` }];
    },
    retain: (source) => void retained.push(source),
    release: (source) => void released.push(source),
    takeRetired: () => retired.splice(0),
  };
  return { compiler, compiled, primed, retained, released, retired, id };
}

export const encodeScripted = (record: ScriptedProgram): Uint8Array =>
  new TextEncoder().encode(record.candidate);

export function scriptedPolicy(): ReturnType<typeof scriptedCompiler> & {
  readonly policy: ClassPolicy;
} {
  const scripted = scriptedCompiler();
  return {
    ...scripted,
    policy: createClassPolicy({ compiler: scripted.compiler, encode: encodeScripted }),
  };
}
