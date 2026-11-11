import { createRequire } from "node:module";
import { version } from "react";

const reconcilerMetadata: unknown = createRequire(import.meta.url)("react-reconciler/package.json");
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
  if (
    match !== null &&
    match[1] === "19" &&
    Number(match[2]) >= 3 &&
    installedReconcilerVersion === "0.34.0"
  ) {
    return;
  }
  throw Object.assign(
    new Error(
      "SyTUI React compatibility error: requires react >=19.3.0 <20 and react-reconciler 0.34.0.",
    ),
    {
      code: "SYTUI_REACT_INCOMPATIBLE_VERSION",
      remedy:
        "Install react@19.3.0 and react-reconciler@0.34.0, remove incompatible overrides, and reinstall @sytui/react.",
    },
  );
}

assertReactCompatibility();
