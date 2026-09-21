/** Key routes accepted by tree typeahead navigation. */
export const TREE_TYPEAHEAD_KEYS = Object.freeze(
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    .split("")
    .filter((key) => key.toLowerCase() !== "j" && key.toLowerCase() !== "k")
    .map((key) => ({ keys: [key] })),
);
