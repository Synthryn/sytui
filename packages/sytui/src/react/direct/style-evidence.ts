/** What a node commits for Tailwind conditions that read attributes and markers, not interaction. */
export interface DirectStyleEvidence {
  /** `aria-*` props; the key is the name without the prefix. */
  readonly aria: readonly { readonly key: string; readonly value: string }[];
  /** `data-*` props; the key is the name without the prefix. */
  readonly data: readonly { readonly key: string; readonly value: string }[];
  /** `group` / `group/name` class tokens; "" is the bare marker. */
  readonly groups: readonly string[];
  /** `peer` / `peer/name` class tokens. */
  readonly peers: readonly string[];
  /** `@container` / `@container/name`; null when the node is no container. */
  readonly container: { readonly name: string } | null;
  /** The node's own `dir` prop; `ltr:` / `rtl:` resolve the nearest one. */
  readonly dir?: "ltr" | "rtl";
  readonly checked?: boolean;
  readonly expanded?: boolean;
  /** `disabled` / `isDisabled` / `aria-disabled` / `semantics.state.disabled`. `invalid` rides in `aria`. */
  readonly disabled?: boolean;
}

/** Bounds the host admits (`native-recovery-snapshot.ts`); evidence beyond them is not committed. */
const MAX_ENTRIES = 32;
const MAX_KEY = 64;
const MAX_VALUE = 128;

type Props = Readonly<Record<string, unknown>>;
type Entries = { key: string; value: string }[];

function textOf(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "boolean" || typeof value === "number" || typeof value === "bigint") {
    return String(value);
  }
  return null;
}

function attributes(props: Props, prefix: string): Entries {
  const entries: Entries = [];
  for (const name of Object.keys(props)) {
    if (!name.startsWith(prefix) || entries.length === MAX_ENTRIES) continue;
    const key = name.slice(prefix.length);
    const value = textOf(props[name]);
    if (key === "" || key.length > MAX_KEY || value === null) continue;
    // An empty value still counts: `data-[open]:` matches on presence.
    if (value.length > MAX_VALUE) continue;
    // The host rejects control characters; a multi-line `aria-label` must not fail the commit.
    if (/\p{Cc}/u.test(value)) continue;
    entries.push({ key, value });
  }
  return entries.toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** The marker name of `token` (`group` -> "", `group/card` -> "card"), or null for another token. */
function marker(token: string, base: string): string | null {
  if (token === base) return "";
  if (!token.startsWith(`${base}/`)) return null;
  const name = token.slice(base.length + 1);
  return name === "" || name.length > MAX_KEY ? null : name;
}

/** A boolean-ish prop: `true` or "true" is set, anything else defined is unset. */
function flag(value: unknown): boolean | undefined {
  return value === undefined ? undefined : value === true || value === "true";
}

/** `semantics.state.disabled`, the input-style spelling of a disabled control. */
function semanticDisabled(semantics: unknown): unknown {
  if (typeof semantics !== "object" || semantics === null || !("state" in semantics)) {
    return undefined;
  }
  const { state } = semantics;
  return typeof state === "object" && state !== null && "disabled" in state
    ? state.disabled
    : undefined;
}

/** The `group`, `peer` and `@container` markers of one class list. */
function classMarkers(
  source: unknown,
): Pick<DirectStyleEvidence, "groups" | "peers" | "container"> {
  const groups: string[] = [];
  const peers: string[] = [];
  let container: { name: string } | null = null;
  if (typeof source === "string" && source !== "") {
    for (const token of source.split(/\s+/u)) {
      const group = marker(token, "group");
      if (group !== null && groups.length < MAX_ENTRIES) groups.push(group);
      const peer = marker(token, "peer");
      if (peer !== null && peers.length < MAX_ENTRIES) peers.push(peer);
      const name = marker(token, "@container");
      if (name !== null) container = { name };
    }
  }
  return { groups, peers, container };
}

/**
 * What HTML form pseudo-classes read, under `html-` names so `aria-required:` and friends do not
 * match them. `value` is the text of an input, undefined for another element.
 */
function formEntries(props: Props, value: string | undefined): Entries {
  const entries: Entries = [];
  const required = flag(props.required);
  // An input without `required` is `:optional`; other elements are neither.
  if (required === true || (value !== undefined && props["aria-required"] === undefined)) {
    entries.push({ key: "html-required", value: String(required === true) });
  }
  if (value === undefined) return entries;
  if (flag(props.readOnly) === true) entries.push({ key: "html-readonly", value: "true" });
  if (value === "" && typeof props.placeholder === "string") {
    entries.push({ key: "html-placeholder-shown", value: "true" });
  }
  return entries;
}

/** The evidence of one node's props, or null when it commits none. */
export function styleEvidenceOf(props: Props, value?: string): DirectStyleEvidence | null {
  const aria = [...attributes(props, "aria-"), ...formEntries(props, value)];
  const data = attributes(props, "data-");
  const checked = props.checked ?? props.isChecked ?? props["aria-checked"];
  const expanded =
    props.isExpanded ??
    props["aria-expanded"] ??
    (typeof props.open === "boolean" ? props.open : undefined);
  const disabled = flag(
    props.disabled ??
      props.isDisabled ??
      props["aria-disabled"] ??
      semanticDisabled(props.semantics),
  );
  // `invalid:` is `:invalid`; a flagged control publishes it as the `invalid` aria entry.
  if (
    flag(props.invalid ?? props.isInvalid) === true &&
    !aria.some(({ key }) => key === "invalid")
  ) {
    aria.push({ key: "invalid", value: "true" });
  }
  const dir =
    typeof props.dir === "string" && /^(?:ltr|rtl)$/iu.test(props.dir)
      ? (props.dir.toLowerCase() as "ltr" | "rtl")
      : undefined;
  const { groups, peers, container } = classMarkers(props.className);
  if (
    aria.length + data.length + groups.length + peers.length === 0 &&
    container === null &&
    dir === undefined &&
    checked === undefined &&
    expanded === undefined &&
    disabled === undefined
  ) {
    return null;
  }
  return {
    aria,
    data,
    groups,
    peers,
    container,
    ...(dir === undefined ? {} : { dir }),
    ...(checked === undefined ? {} : { checked: checked === true || checked === "true" }),
    ...(expanded === undefined ? {} : { expanded: expanded === true || expanded === "true" }),
    ...(disabled === undefined ? {} : { disabled }),
  };
}

/** The most changes a journal replays; past it the reader rebuilds from the whole map. */
const MAX_JOURNAL = 4096;

/**
 * The evidence of every emitted node, with an ordered journal of its changes since the last
 * `takeChanges`, so a reader of a steady scene visits the nodes that changed and not the whole map.
 * Built empty: a constructor that took entries would call `set` before the journal exists.
 */
export class StyleEvidenceMap extends Map<bigint, DirectStyleEvidence> {
  #journal: [bigint, boolean][] = [];
  #overflowed = false;

  override set(node: bigint, evidence: DirectStyleEvidence): this {
    this.#record(node, false);
    return super.set(node, evidence);
  }

  override delete(node: bigint): boolean {
    const had = super.delete(node);
    if (had) this.#record(node, true);
    return had;
  }

  override clear(): void {
    super.clear();
    this.#journal = [];
    this.#overflowed = true;
  }

  /**
   * Every `[node, removed]` change since the previous call, in order, so replaying them on a copy
   * of the map as it was reproduces its entry order; null when the journal overflowed.
   */
  takeChanges(): readonly (readonly [bigint, boolean])[] | null {
    const changes = this.#overflowed ? null : this.#journal;
    this.#journal = [];
    this.#overflowed = false;
    return changes;
  }

  #record(node: bigint, removed: boolean): void {
    if (this.#overflowed) return;
    if (this.#journal.length >= MAX_JOURNAL) {
      this.#journal = [];
      this.#overflowed = true;
      return;
    }
    this.#journal.push([node, removed]);
  }
}
