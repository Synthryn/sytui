import {
  CROSS_LANGUAGE_FIELDS,
  type CrossLanguageField,
  type CrossLanguageName,
} from "./cross-language.ts";

export function isLanguage(value: unknown): value is CrossLanguageName {
  return value === "rust" || value === "node" || value === "python" || value === "go";
}

export function validFields(
  value: unknown,
  allowEmpty: boolean,
): readonly CrossLanguageField[] | null {
  if (
    !isUnknownArray(value) ||
    (!allowEmpty && value.length === 0) ||
    value.length > CROSS_LANGUAGE_FIELDS.length ||
    new Set(value).size !== value.length
  ) {
    return null;
  }
  const fields: CrossLanguageField[] = [];
  for (const field of value) {
    const matched = CROSS_LANGUAGE_FIELDS.find((candidate) => candidate === field);
    if (matched === undefined) return null;
    fields.push(matched);
  }
  return Object.freeze(fields);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}
