/** Looks strings up by the language of a BCP 47 tag, falling back to English. */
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
