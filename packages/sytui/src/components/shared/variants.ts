import { cn } from "../../jsx/class-names.ts";
import { knownName } from "./known-name.ts";

type Options = Readonly<Record<string, Readonly<Record<string, string>>>>;
type Choice<V extends Options> = { readonly [K in keyof V]?: keyof V[K] | undefined };

export interface VariantConfig<V extends Options> {
  /** Classes every variant has. */
  readonly base?: string;
  /** One table per choice: `{ tone: { primary: "...", quiet: "..." } }`. */
  readonly variants: V;
  /** What an unset choice means. */
  readonly defaults?: Choice<V>;
  /** Classes for combinations, applied after the tables. */
  readonly combined?: readonly (Choice<V> & { readonly class: string })[];
}

/** The props of a component made with {@link variants}. */
export type VariantProps<F> = F extends (props?: infer P) => string
  ? Omit<NonNullable<P>, "className">
  : never;

const named = (choices: object | undefined, name: string): string | undefined => {
  const value: unknown = choices && Reflect.get(choices, name);
  return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
};

/**
 * Class strings from named choices: `const badge = variants({ base, variants: { tone: {...} } })`, then
 * `badge({ tone: "quiet", className })`. A later part wins over an earlier one; the caller's `className` wins over all.
 * A name a table does not have means the default, with a warning in the log.
 */
export function variants<const V extends Options>(config: VariantConfig<V>) {
  return (props: Choice<V> & { readonly className?: string | undefined } = {}): string => {
    const chosen = new Map(
      Object.entries(config.variants).map(([name, table]) => {
        const fallback = named(config.defaults, name);
        const value = named(props, name) ?? fallback;
        return [name, value === undefined ? value : knownName(name, value, table, fallback)];
      }),
    );
    const parts = Object.entries(config.variants).map(([name, table]) => {
      const value = chosen.get(name);
      return value === undefined ? undefined : table[value];
    });
    const combined = (config.combined ?? [])
      .filter(({ class: _class, ...when }) =>
        Object.entries(when).every(([name, value]) => chosen.get(name) === String(value)),
      )
      .map((entry) => entry.class);
    return cn(config.base, ...parts, ...combined, props.className);
  };
}
