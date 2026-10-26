import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const CARGO_RUSTFLAGS_SEPARATOR = "\u001f";
const RUST_WHITESPACE = new Set([
  0x0009, 0x000a, 0x000b, 0x000c, 0x000d, 0x0020, 0x0085, 0x00a0, 0x1680, 0x2000, 0x2001, 0x2002,
  0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f,
  0x3000,
]);

export function styleCargoEnvironment(root) {
  const env = { ...process.env };
  if (Object.hasOwn(env, "CARGO_ENCODED_RUSTFLAGS")) {
    const remap = cargoRootRemap(root);
    env.CARGO_ENCODED_RUSTFLAGS = env.CARGO_ENCODED_RUSTFLAGS
      ? `${env.CARGO_ENCODED_RUSTFLAGS}${CARGO_RUSTFLAGS_SEPARATOR}${remap}`
      : remap;
  } else if (Object.hasOwn(env, "RUSTFLAGS")) {
    const flags = env.RUSTFLAGS.split(" ")
      .map(trimRustWhitespace)
      .filter((flag) => flag.length > 0);
    if (flags.some((flag) => flag.includes(CARGO_RUSTFLAGS_SEPARATOR))) return env;
    env.CARGO_ENCODED_RUSTFLAGS = [...flags, cargoRootRemap(root)].join(CARGO_RUSTFLAGS_SEPARATOR);
  } else if (!implicitCargoRustflags(root, env)) {
    const defaultDarwinLinker =
      process.platform === "darwin" &&
      !Object.hasOwn(env, "CARGO_BUILD_TARGET") &&
      !Object.keys(env).some((key) => key.startsWith("CARGO_TARGET_") && key.endsWith("_LINKER"));
    env.CARGO_ENCODED_RUSTFLAGS = cargoRootRemap(root, defaultDarwinLinker);
  }
  return env;
}

function cargoRootRemap(root, includeLinkerPrefix = false) {
  const lexicalRoot = resolve(root);
  if (containsControlCharacter(lexicalRoot)) {
    throw new Error("style Cargo root cannot contain control characters such as NUL or U+001F");
  }
  const compilationRoot = existsSync(lexicalRoot) ? realpathSync.native(lexicalRoot) : lexicalRoot;
  if (containsControlCharacter(compilationRoot)) {
    throw new Error("style Cargo root cannot contain control characters such as NUL or U+001F");
  }
  const remap = `--remap-path-prefix=${compilationRoot}=/sytui`;
  if (!includeLinkerPrefix) return remap;
  // Mach-O object locators bypass rustc's source-path remap.
  return [
    "-Clink-arg=-Xlinker",
    "-Clink-arg=-oso_prefix",
    "-Clink-arg=-Xlinker",
    `-Clink-arg=${join(compilationRoot, "/")}`,
    remap,
  ].join(CARGO_RUSTFLAGS_SEPARATOR);
}

function trimRustWhitespace(value) {
  const characters = [...value];
  let start = 0;
  let end = characters.length;
  while (start < end && RUST_WHITESPACE.has(characters[start].codePointAt(0) ?? 0)) start += 1;
  while (end > start && RUST_WHITESPACE.has(characters[end - 1].codePointAt(0) ?? 0)) end -= 1;
  return characters.slice(start, end).join("");
}

function containsControlCharacter(value) {
  return [...value].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f);
  });
}

function implicitCargoRustflags(root, env) {
  if (
    Object.keys(env).some(
      (key) =>
        key === "CARGO_BUILD_RUSTFLAGS" ||
        (key.startsWith("CARGO_TARGET_") && key.endsWith("_RUSTFLAGS")),
    )
  ) {
    return true;
  }
  const lexicalRoot = resolve(root);
  const compilationRoot = existsSync(lexicalRoot) ? realpathSync.native(lexicalRoot) : lexicalRoot;
  const home = env.CARGO_HOME || homedir();
  if (!home) return true;
  const cargoHome = env.CARGO_HOME
    ? resolve(compilationRoot, home)
    : resolve(compilationRoot, home, ".cargo");
  if (
    [join(cargoHome, "config"), join(cargoHome, "config.toml")].some(existsSync) ||
    cargoConfigDirectories(lexicalRoot).some(existsSync)
  ) {
    return true;
  }
  return cargoConfigDirectories(compilationRoot).some(existsSync);
}

function cargoConfigDirectories(root) {
  const configurations = [];
  for (let directory = root; ; directory = dirname(directory)) {
    configurations.push(join(directory, ".cargo", "config"));
    configurations.push(join(directory, ".cargo", "config.toml"));
    const parent = dirname(directory);
    if (parent === directory) return configurations;
  }
}
