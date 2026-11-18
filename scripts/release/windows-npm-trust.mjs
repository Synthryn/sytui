import { win32 } from "node:path";

function windowsPathChain(path) {
  const chain = [];
  let current = path;
  while (true) {
    chain.push(current);
    const parent = win32.dirname(current);
    if (parent === current) return chain.toReversed();
    current = parent;
  }
}

function comparableWindowsPath(path) {
  if (typeof path !== "string") return null;
  const normalized = win32.normalize(path);
  return (normalized.length > 3 ? normalized.replace(/[\\/]$/u, "") : normalized).toLowerCase();
}

export function isTrustedWindowsNpmCli(path, lstat, realpath) {
  for (const entry of windowsPathChain(path)) {
    let metadata;
    try {
      metadata = lstat(entry);
    } catch {
      return false;
    }
    if (metadata.isSymbolicLink()) return false;
    let canonical;
    try {
      canonical = realpath(entry);
    } catch {
      return false;
    }
    if (comparableWindowsPath(canonical) !== comparableWindowsPath(entry)) return false;
    if (entry === path ? !metadata.isFile() : !metadata.isDirectory()) return false;
  }
  return true;
}
