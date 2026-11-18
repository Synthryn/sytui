import { lstatSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { sha256File } from "./release-toolchain.mjs";

function commandPath(command, environment) {
  const path = environment.PATH ?? environment.Path;
  if (typeof path !== "string") return undefined;
  const suffixes =
    process.platform === "win32"
      ? (environment.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((suffix) => suffix !== "")
      : [""];
  for (const directory of path.split(delimiter)) {
    if (directory === "") continue;
    for (const suffix of suffixes) {
      const candidate = resolve(directory, `${command}${suffix.toLowerCase()}`);
      try {
        const metadata = lstatSync(candidate);
        if (
          (metadata.isFile() || metadata.isSymbolicLink()) &&
          (process.platform === "win32" || (metadata.mode & 0o111) !== 0)
        ) {
          return candidate;
        }
      } catch (error) {
        if (error?.code !== "ENOENT") {
          throw new Error(`release ${command} command path cannot be inspected: ${candidate}`, {
            cause: error,
          });
        }
      }
    }
  }
  return undefined;
}

function isDefaultRustupProxy(path) {
  const cargoBin = resolve(userInfo().homedir, ".cargo", "bin");
  if (dirname(path) !== cargoBin) return false;
  const rustup = join(cargoBin, process.platform === "win32" ? "rustup.exe" : "rustup");
  try {
    const rustupMetadata = lstatSync(rustup);
    if (
      !rustupMetadata.isFile() ||
      (process.platform !== "win32" && (rustupMetadata.mode & 0o111) === 0)
    ) {
      return false;
    }
    const metadata = lstatSync(path);
    return metadata.isSymbolicLink()
      ? realpathSync(path) === realpathSync(rustup)
      : sha256File(path, "Rustup proxy") === sha256File(rustup, "Rustup");
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

export function assertPinnedProducerCommands(toolchain, environment) {
  for (const [command, expected] of [
    ["cargo", toolchain.cargo],
    ["rustc", toolchain.rustc],
  ]) {
    const actual = commandPath(command, environment);
    if (
      actual === undefined ||
      (resolve(actual) !== resolve(expected) && !isDefaultRustupProxy(actual))
    ) {
      throw new Error(`release native producer ${command} command is not pinned`);
    }
  }
}
