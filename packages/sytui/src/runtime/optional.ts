/** `T` with every key whose value may be `undefined` made optional and `undefined` removed from it. */
export type WithoutUndefined<T extends object> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K];
} & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined>;
};

/** `T` with `undefined` also accepted for every optional key, which `omitUndefinedFor` drops. */
export type OmittableUndefined<T> = {
  [K in keyof T]: T[K] | (object extends Pick<T, K> ? undefined : never);
};

/**
 * Drops keys whose value is `undefined`, so an absent option stays absent under
 * `exactOptionalPropertyTypes` instead of arriving as an explicit `undefined`.
 */
export function omitUndefined<const T extends object>(value: T): WithoutUndefined<T>;
export function omitUndefined(value: object): object {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}

/**
 * `omitUndefined` for an argument whose expected type `T` is known: required keys stay required
 * and callbacks keep their contextual parameter types.
 */
export function omitUndefinedFor<T extends object>(value: OmittableUndefined<NoInfer<T>>): T;
export function omitUndefinedFor(value: object): object {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}
