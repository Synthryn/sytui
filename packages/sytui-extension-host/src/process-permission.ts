export interface NodePermissionOptions {
  readonly allowFsRead?: readonly string[];
  readonly allowChildProcess?: boolean;
}

export function nodePermissionArguments(
  options: NodePermissionOptions = {},
): readonly string[] | null {
  if (process.platform !== "darwin" && process.platform !== "linux") return null;
  const permissionFlag = process.allowedNodeEnvironmentFlags.has("--permission")
    ? "--permission"
    : process.allowedNodeEnvironmentFlags.has("--experimental-permission")
      ? "--experimental-permission"
      : null;
  if (permissionFlag === null || !process.allowedNodeEnvironmentFlags.has("--allow-fs-read")) {
    return null;
  }
  const argumentsList = [permissionFlag, "--allow-fs-read=/dev/fd/3"];
  for (const path of options.allowFsRead ?? []) {
    argumentsList.push(`--allow-fs-read=${path}`);
  }
  if (options.allowChildProcess === true) {
    if (!process.allowedNodeEnvironmentFlags.has("--allow-child-process")) return null;
    argumentsList.push("--allow-child-process");
  }
  return argumentsList;
}
