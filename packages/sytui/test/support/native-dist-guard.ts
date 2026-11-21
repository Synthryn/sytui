import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const NATIVE_DIRECTORY = fileURLToPath(new URL("../../dist/native", import.meta.url));

function nativeDigest(): string {
  const hash = createHash("sha256");
  if (!existsSync(NATIVE_DIRECTORY)) return "absent";
  const names = readdirSync(NATIVE_DIRECTORY, { recursive: true, encoding: "utf8" }).toSorted();
  for (const name of names) {
    hash.update(`${name}\0`);
    try {
      hash.update(readFileSync(join(NATIVE_DIRECTORY, name)));
    } catch {
      hash.update("<directory>");
    }
  }
  return hash.digest("hex");
}

/** Suites must work on private copies: the shared attestation files are read by concurrent suites. */
export function setup(): () => void {
  const before = nativeDigest();
  return () => {
    if (nativeDigest() !== before) {
      throw new Error("a test modified the shared dist/native; operate on a private copy instead");
    }
  };
}
