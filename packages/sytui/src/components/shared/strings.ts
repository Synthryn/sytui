/**
 * A table of fixed UI strings per language. The returned lookup reads the language of a BCP 47
 * tag (`"de-DE"` -> `de`) and falls back to English, so a locale without a translation still
 * shows words instead of a key.
 */
export function defineStrings<Key extends string>(
  table: { readonly en: Readonly<Record<Key, string>> } & Readonly<
    Record<string, Readonly<Record<Key, string>>>
  >,
): (locale: string, key: Key) => string {
  return (locale, key) => {
    const tag = locale.split(/[-_]/u)[0]?.toLowerCase() ?? "en";
    // `iw` is the legacy tag of Hebrew.
    const language = tag === "iw" ? "he" : tag;
    return (Object.hasOwn(table, language) ? table[language] : undefined)?.[key] ?? table.en[key];
  };
}
