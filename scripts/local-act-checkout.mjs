import { realpathSync } from "node:fs";

export const LOCAL_ACT_GIT_DIR = "/sytui-act-git";

const GIT_SPECIAL_PATH_CHARACTERS = Object.freeze(["*", "?", "[", "]", "~", "%", "\\"]);

function fail(message) {
  throw new Error(`local Act checkout: ${message}`);
}

function hasControlCharacter(path) {
  for (const character of path) {
    const code = character.codePointAt(0);
    if (code !== undefined && (code <= 0x1f || (code >= 0x7f && code <= 0x9f))) return true;
  }
  return false;
}

function isLiteralPath(path) {
  return (
    typeof path === "string" &&
    path.length > 0 &&
    path.startsWith("/") &&
    !hasControlCharacter(path) &&
    !GIT_SPECIAL_PATH_CHARACTERS.some((character) => path.includes(character))
  );
}

function physicalPath(path, label, realpath) {
  if (!isLiteralPath(path)) fail(`${label} is not a literal physical path`);
  if (path.includes("//") || path.split("/").some((segment) => segment === "." || segment === ".."))
    fail(`${label} contains a path alias`);
  if (path.length > 1 && path.endsWith("/")) fail(`${label} contains a path alias`);
  let physical;
  try {
    physical = realpath(path);
  } catch (error) {
    throw new Error(`local Act checkout: could not resolve ${label}`, { cause: error });
  }
  if (!isLiteralPath(physical)) fail(`${label} resolves to an unsafe physical path`);
  if (physical !== path) fail(`${label} must equal its physical realpath`);
  return physical;
}

export function verifyLocalActCheckout({
  act = process.env.ACT,
  gitDirectory = process.env.SYTUI_GIT_DIR,
  workspace = process.env.GITHUB_WORKSPACE,
  currentDirectory = process.cwd(),
  realpath = realpathSync,
} = {}) {
  if (act !== "true") return null;
  if (gitDirectory !== LOCAL_ACT_GIT_DIR) fail(`ACT requires SYTUI_GIT_DIR=${LOCAL_ACT_GIT_DIR}`);
  const physicalCurrent = physicalPath(currentDirectory, "current checkout", realpath);
  const physicalWorkspace = physicalPath(workspace, "GITHUB_WORKSPACE", realpath);
  if (physicalCurrent !== physicalWorkspace)
    fail("GITHUB_WORKSPACE does not match the physical current checkout");
  return Object.freeze({ gitDirectory: LOCAL_ACT_GIT_DIR, workspace: physicalCurrent });
}
