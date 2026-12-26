import { cn } from "../../jsx/class-names.ts";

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

/**
 * Class strings from named choices: `const badge = variants({ base, variants: { tone: {...} } })`, then
 * `badge({ tone: "quiet", className })`. A later part wins over an earlier one; the caller's `className` wins over all.
 */
export function variants<const V extends Options>(config: VariantConfig<V>) {
  return (props: Choice<V> & { readonly className?: string | undefined } = {}): string => {
    const chosen = (name: string): string | undefined => {
      const value: unknown =
        Reflect.get(props, name) ?? (config.defaults && Reflect.get(config.defaults, name));
      return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
    };
    const parts = Object.entries(config.variants).map(([name, table]) => {
      const value = chosen(name);
      return value === undefined ? undefined : table[value];
    });
    const combined = (config.combined ?? [])
      .filter(({ class: _class, ...when }) =>
        Object.entries(when).every(([name, value]) => chosen(name) === String(value)),
      )
      .map((entry) => entry.class);
    return cn(config.base, ...parts, ...combined, props.className);
  };
}
