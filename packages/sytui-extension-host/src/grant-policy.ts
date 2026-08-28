import {
  componentFailure,
  componentSuccess,
  type ComponentCapabilityGrant,
  type ComponentCapabilityRequest,
  type ComponentGrant,
  type ComponentHostResult,
  type ComponentImportRule,
  type ComponentManifest,
  type ComponentHostPolicy,
} from "./contracts.ts";
import { immutableArray, immutableRecord } from "./detached-record.ts";

interface GrantCandidates {
  readonly declared: readonly string[];
  readonly requests: readonly ComponentCapabilityRequest[];
  readonly orderedRequests: readonly ComponentCapabilityRequest[];
}

export function resolveGrant(
  manifest: ComponentManifest,
  policy: ComponentHostPolicy,
): ComponentHostResult<ComponentGrant> {
  const unknownCapability = findUnknownCapability(manifest.capabilityRequests);
  if (unknownCapability !== null) {
    return componentFailure(
      "SYTUI_COMPONENT_CAPABILITY_DENIED",
      "security-refusal",
      "component.admit",
      ["task.timer, diagnostics.structured, or an exact host-defined application capability"],
      [unknownCapability],
      "remove the unknown capability from the Component manifest",
      { instanceId: manifest.instanceId },
      "never",
    );
  }
  const candidates = collectGrantCandidates(manifest, policy);
  const declarationFailure = validateImportedDeclarations(manifest, policy);
  if (declarationFailure !== null) return declarationFailure;
  const requiredFailure = validateRequiredCapabilities(manifest, candidates.requests);
  if (requiredFailure !== null) return requiredFailure;
  const importFailure = validateImports(manifest, policy, candidates);
  if (importFailure !== null) return importFailure;
  return componentSuccess(buildGrant(manifest.imports, candidates.orderedRequests));
}

export function containsString(values: readonly string[], candidate: string): boolean {
  for (let index = 0; index < values.length; index += 1) {
    if (values[index] === candidate) return true;
  }
  return false;
}

function findUnknownCapability(requests: readonly ComponentCapabilityRequest[]): string | null {
  for (let index = 0; index < requests.length; index += 1) {
    const request = requests[index];
    if (request !== undefined && !isComponentCapability(request.capability)) {
      return request.capability;
    }
  }
  return null;
}

function collectGrantCandidates(
  manifest: ComponentManifest,
  policy: ComponentHostPolicy,
): GrantCandidates {
  const intersection: string[] = [];
  for (let index = 0; index < policy.supportedCapabilities.length; index += 1) {
    const capability = policy.supportedCapabilities[index];
    if (
      capability !== undefined &&
      containsString(policy.applicationCapabilities, capability) &&
      containsString(policy.userCapabilities, capability)
    ) {
      intersection[intersection.length] = capability;
    }
  }
  const declared: string[] = [];
  for (let index = 0; index < manifest.capabilityRequests.length; index += 1) {
    const request = manifest.capabilityRequests[index];
    if (request !== undefined) declared[declared.length] = request.capability;
  }
  const requests: ComponentCapabilityRequest[] = [];
  for (let index = 0; index < manifest.capabilityRequests.length; index += 1) {
    const request = manifest.capabilityRequests[index];
    if (
      request !== undefined &&
      containsString(intersection, request.capability) &&
      capabilityScopeAllowed(request)
    ) {
      requests[requests.length] = request;
    }
  }
  return {
    declared,
    requests,
    orderedRequests: sortCapabilityRequests(requests),
  };
}

function validateImportedDeclarations(
  manifest: ComponentManifest,
  policy: ComponentHostPolicy,
): ComponentHostResult<never> | null {
  for (let index = 0; index < manifest.imports.length; index += 1) {
    const importId = manifest.imports[index];
    if (importId === undefined) continue;
    const rule = findImportRule(policy.importAllowlist, importId);
    if (rule !== null && !hasDeclaredCapability(manifest.capabilityRequests, rule.capability)) {
      return componentFailure(
        "SYTUI_COMPONENT_CAPABILITY_DENIED",
        "security-refusal",
        "component.admit",
        ["the imported capability at its supported scope"],
        [importId],
        "request the import at the supported instance scope or remove it",
        { instanceId: manifest.instanceId },
        "never",
      );
    }
  }
  return null;
}

function validateRequiredCapabilities(
  manifest: ComponentManifest,
  grantedRequests: readonly ComponentCapabilityRequest[],
): ComponentHostResult<never> | null {
  for (let index = 0; index < manifest.capabilityRequests.length; index += 1) {
    const request = manifest.capabilityRequests[index];
    if (
      request !== undefined &&
      request.required &&
      !hasGrantedRequest(grantedRequests, request.capability, request.scope)
    ) {
      return componentFailure(
        "SYTUI_COMPONENT_CAPABILITY_DENIED",
        "unavailable-capability",
        "component.admit",
        [request.capability],
        ["unavailable"],
        "grant the required capability at every policy layer or remove the requirement",
        { instanceId: manifest.instanceId },
        "after-correction",
        "unavailable",
      );
    }
  }
  return null;
}

function validateImports(
  manifest: ComponentManifest,
  policy: ComponentHostPolicy,
  candidates: GrantCandidates,
): ComponentHostResult<never> | null {
  for (let index = 0; index < manifest.imports.length; index += 1) {
    const importId = manifest.imports[index];
    if (importId === undefined) continue;
    const rule = findImportRule(policy.importAllowlist, importId);
    if (rule === null) {
      return componentFailure(
        "SYTUI_COMPONENT_IMPORT_DENIED",
        "security-refusal",
        "component.admit",
        ["an exact value-only import on the host allowlist"],
        [importId],
        "remove the denied import; broad WASI and host authority are unavailable",
        { instanceId: manifest.instanceId },
        "never",
      );
    }
    if (
      !containsString(candidates.declared, rule.capability) ||
      !hasGrantedCapability(candidates.requests, rule)
    ) {
      return componentFailure(
        "SYTUI_COMPONENT_CAPABILITY_DENIED",
        "security-refusal",
        "component.admit",
        [`declared and effective capability ${rule.capability}`],
        [importId],
        "declare the import capability and grant it at every policy layer",
        { instanceId: manifest.instanceId },
        "never",
      );
    }
  }
  return null;
}

function buildGrant(
  imports: readonly string[],
  orderedRequests: readonly ComponentCapabilityRequest[],
): ComponentGrant {
  const granted: string[] = [];
  const capabilityScopes: ComponentCapabilityGrant[] = [];
  for (let index = 0; index < orderedRequests.length; index += 1) {
    const request = orderedRequests[index];
    if (request === undefined) continue;
    granted[granted.length] = request.capability;
    capabilityScopes[capabilityScopes.length] = immutableRecord<ComponentCapabilityGrant>([
      ["capability", request.capability],
      ["scope", request.scope],
    ]);
  }
  return immutableRecord<ComponentGrant>([
    ["capabilities", immutableArray(granted)],
    ["capabilityScopes", immutableArray(capabilityScopes)],
    ["imports", imports],
  ]);
}

function findImportRule(
  rules: readonly ComponentImportRule[],
  importId: string,
): ComponentImportRule | null {
  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index];
    if (rule !== undefined && rule.importId === importId) return rule;
  }
  return null;
}

function hasGrantedCapability(
  requests: readonly ComponentCapabilityRequest[],
  rule: ComponentImportRule,
): boolean {
  for (let index = 0; index < requests.length; index += 1) {
    const request = requests[index];
    if (
      request !== undefined &&
      request.capability === rule.capability &&
      capabilityScopeAllowed(request)
    ) {
      return true;
    }
  }
  return false;
}

function hasDeclaredCapability(
  requests: readonly ComponentCapabilityRequest[],
  capability: string,
): boolean {
  for (let index = 0; index < requests.length; index += 1) {
    const request = requests[index];
    if (
      request !== undefined &&
      request.capability === capability &&
      capabilityScopeAllowed(request)
    ) {
      return true;
    }
  }
  return false;
}

function hasGrantedRequest(
  requests: readonly ComponentCapabilityRequest[],
  capability: string,
  scope: ComponentCapabilityRequest["scope"],
): boolean {
  for (let index = 0; index < requests.length; index += 1) {
    const request = requests[index];
    if (request !== undefined && request.capability === capability && request.scope === scope) {
      return true;
    }
  }
  return false;
}

function sortCapabilityRequests(
  requests: readonly ComponentCapabilityRequest[],
): ComponentCapabilityRequest[] {
  const sorted: ComponentCapabilityRequest[] = [];
  for (let index = 0; index < requests.length; index += 1) {
    const request = requests[index];
    if (request === undefined) continue;
    let insertion = sorted.length;
    while (insertion > 0) {
      const prior = sorted[insertion - 1];
      if (prior === undefined || prior.capability <= request.capability) break;
      insertion -= 1;
    }
    for (let move = sorted.length; move > insertion; move -= 1) {
      const prior = sorted[move - 1];
      if (prior !== undefined) sorted[move] = prior;
    }
    sorted[insertion] = request;
  }
  return sorted;
}

function capabilityScopeAllowed(
  request: ComponentCapabilityRequest,
): request is ComponentCapabilityRequest & { readonly scope: "instance" } {
  return request.scope === "instance";
}

function isComponentCapability(value: string): boolean {
  return (
    value === "diagnostics.structured" ||
    value === "task.timer" ||
    /^application\.[a-z][a-z0-9.-]{0,63}\.(?:command|snapshot)$/u.test(value)
  );
}
