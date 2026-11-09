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
  readonly checked?: boolean;
  readonly expanded?: boolean;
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
    if (value === "" || value.length > MAX_VALUE) continue;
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

/** The evidence of one node's props, or null when it commits none. */
export function styleEvidenceOf(props: Props): DirectStyleEvidence | null {
  const aria = attributes(props, "aria-");
  const data = attributes(props, "data-");
  const checked = props.checked ?? props.isChecked ?? props["aria-checked"];
  const expanded = props.isExpanded ?? props["aria-expanded"];
  const groups: string[] = [];
  const peers: string[] = [];
  let container: { name: string } | null = null;
  const source = props.className;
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
  if (
    aria.length + data.length + groups.length + peers.length === 0 &&
    container === null &&
    checked === undefined &&
    expanded === undefined
  ) {
    return null;
  }
  return {
    aria,
    data,
    groups,
    peers,
    container,
    ...(checked === undefined ? {} : { checked: checked === true || checked === "true" }),
    ...(expanded === undefined ? {} : { expanded: expanded === true || expanded === "true" }),
  };
}
