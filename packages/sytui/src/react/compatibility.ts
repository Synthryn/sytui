import { createRequire } from "node:module";
import { version } from "react";
import { BUNDLED_REMEDY } from "../runtime/bundled-remedy.ts";

function readReconcilerMetadata(): unknown {
  try {
    return createRequire(import.meta.url)("react-reconciler/package.json");
  } catch (cause) {
    throw new Error(`SyTUI cannot find react-reconciler: ${BUNDLED_REMEDY}`, { cause });
  }
}

const reconcilerMetadata = readReconcilerMetadata();
const reconcilerVersion =
  typeof reconcilerMetadata === "object" &&
  reconcilerMetadata !== null &&
  "version" in reconcilerMetadata
    ? reconcilerMetadata.version
    : undefined;

export function assertReactCompatibility(
  reactVersion: unknown = version,
  installedReconcilerVersion: unknown = reconcilerVersion,
): void {
  const match =
    typeof reactVersion === "string" ? /^(\d+)\.(\d+)\.(\d+)$/u.exec(reactVersion) : null;
  const reactSupported = match !== null && match[1] === "19" && Number(match[2]) >= 3;
  if (reactSupported && installedReconcilerVersion === "0.34.0") return;
  throw Object.assign(
    new Error(
      reactSupported
        ? `SyTUI needs react-reconciler 0.34.0, found ${String(installedReconcilerVersion)}.`
        : `SyTUI needs React 19.3.0 or newer (below 20), found ${String(reactVersion)}.`,
    ),
    {
      code: "SYTUI_REACT_INCOMPATIBLE_VERSION",
      remedy: `Install ${reactSupported ? "react-reconciler@0.34.0" : "react@19.3.0"}, remove incompatible overrides, and reinstall @synthryn/sytui.`,
    },
  );
}

assertReactCompatibility();
