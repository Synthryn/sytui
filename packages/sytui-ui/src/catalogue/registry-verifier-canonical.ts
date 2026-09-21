import {
  COMPONENT_CATALOGUE_METADATA_CONTRACT_ID,
  COMPONENT_CATALOGUE_METADATA_DIGEST_SCOPE,
  COMPONENT_CATALOGUE_METADATA_HASH_ALGORITHM,
} from "@sytui/spec";
import { canonicalArray, safeObject } from "./registry-verifier-bounded-json.ts";
import type { LegacySpecComponentValue, SpecComponentValue } from "./registry-verifier-types.ts";

export function canonicalCurrentJson(
  revision: string,
  components: readonly SpecComponentValue[],
): string {
  return JSON.stringify(
    safeObject([
      ["contractId", COMPONENT_CATALOGUE_METADATA_CONTRACT_ID],
      ["revision", revision],
      ["hashAlgorithm", COMPONENT_CATALOGUE_METADATA_HASH_ALGORITHM],
      ["digestScope", COMPONENT_CATALOGUE_METADATA_DIGEST_SCOPE],
      ["components", canonicalArray(components.map(canonicalComponent))],
    ]),
  );
}

export function canonicalLegacyJson(
  revision: string,
  components: readonly LegacySpecComponentValue[],
): string {
  return JSON.stringify(
    safeObject([
      ["components", canonicalArray(components.map(canonicalLegacyComponent))],
      ["revision", revision],
    ]),
  );
}

function canonicalComponent(value: SpecComponentValue): Readonly<Record<string, unknown>> {
  return safeObject([
    ["name", value.name],
    ["aliases", canonicalArray(value.aliases)],
    ["group", value.group],
    ["description", value.description],
    ["props", canonicalArray(value.props)],
    ["states", canonicalArray(value.states)],
    ["parts", canonicalArray(value.parts)],
    ["dataAttributes", canonicalArray(value.dataAttributes)],
    ["events", canonicalArray(value.events)],
    ["semantics", canonicalArray(value.semantics)],
    [
      "recipes",
      safeObject([
        ["default", value.recipes.default],
        ["precedence", canonicalArray(value.recipes.precedence)],
      ]),
    ],
    [
      "examples",
      canonicalArray(
        value.examples.map((example) =>
          safeObject([
            ["id", example.id],
            ["props", example.props],
            ["source", example.source],
            ["title", example.title],
          ]),
        ),
      ),
    ],
  ]);
}

function canonicalLegacyComponent(
  value: LegacySpecComponentValue,
): Readonly<Record<string, unknown>> {
  return safeObject([
    ["name", value.name],
    ["aliases", canonicalArray(value.aliases)],
    ["group", value.group],
    ["props", canonicalArray(value.props)],
    ["states", canonicalArray(value.states)],
    ["parts", canonicalArray(value.parts)],
    ["dataAttributes", canonicalArray(value.dataAttributes)],
    ["events", canonicalArray(value.events)],
    ["semantics", canonicalArray(value.semantics)],
    [
      "recipes",
      safeObject([
        ["default", value.recipes.default],
        ["precedence", canonicalArray(value.recipes.precedence)],
      ]),
    ],
  ]);
}
