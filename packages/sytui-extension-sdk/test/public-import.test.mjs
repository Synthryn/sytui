import assert from "node:assert/strict";
import test from "node:test";

const sdk = await import("@sytui/extension-sdk");

const PUBLIC_EXPORTS = Object.freeze([
  "DEFAULT_DECLARATIVE_PACKAGE_LIMITS",
  "EXTENSION_API_RANGE",
  "EXTENSION_API_VERSION",
  "MAX_APP_LOCAL_COMPONENT_SLOTS",
  "MAX_EXTENSION_API_RANGE_LENGTH",
  "SYTUI_EXTENSION_API_RANGE",
  "SYTUI_EXTENSION_API_VERSION",
  "computeDeclarativePackageDigest",
  "isValidExtensionApiRange",
  "isValidExtensionApiVersion",
  "loadDeclarativePackage",
  "parseAppLocalComponentSlotOverrides",
  "parseAppLocalComponentSlotScope",
  "parseAppLocalComponentSlots",
  "parseDeclarativePackage",
  "satisfiesExtensionApi",
  "validateDeclarativeManifest",
]);

test("compiled extension SDK keeps its exact public export contract", () => {
  assert.deepEqual(Object.keys(sdk).toSorted(), PUBLIC_EXPORTS);
  assert.equal(sdk.SYTUI_EXTENSION_API_VERSION, "0.4");
  assert.equal(sdk.SYTUI_EXTENSION_API_RANGE, ">=0.4 <0.5");
  assert.equal(sdk.EXTENSION_API_VERSION, sdk.SYTUI_EXTENSION_API_VERSION);
  assert.equal(sdk.EXTENSION_API_RANGE, sdk.SYTUI_EXTENSION_API_RANGE);
  assert.equal(sdk.isValidExtensionApiRange(sdk.SYTUI_EXTENSION_API_RANGE), true);
  assert.equal(
    sdk.satisfiesExtensionApi(sdk.SYTUI_EXTENSION_API_VERSION, sdk.SYTUI_EXTENSION_API_RANGE),
    true,
  );
});
