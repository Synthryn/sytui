import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { parseJsonStrict, serializeCanonicalJson } from "../../src/spec/json.ts";

const root = resolve(import.meta.dirname, "../../../..");
const mode = process.argv[2] ?? "--write";
if (mode !== "--write" && mode !== "--check") throw new Error("expected --write or --check");
const contracts = [
  {
    name: "stylesheet-syntax",
    typescript: false,
    id: "sytui.stylesheet.syntax",
    magic: "SYCS",
    prefix: "STYLESHEET_SYNTAX",
    directory: "spec",
    groups: [
      ["limits", "LIMIT"],
      ["nodeTags", "NODE"],
      ["atRuleTags", "AT_RULE"],
      ["tokenTags", "TOKEN"],
    ],
  },
  {
    name: "style-authoring",
    id: "sytui.style.authoring",
    magic: "SYSA",
    prefix: "STYLE_AUTHORING",
    directory: "jsx",
    groups: [
      ["limits", "LIMIT"],
      ["rootTags", "ROOT"],
      ["valueTags", "VALUE"],
    ],
  },
];
for (const contract of contracts) generate(contract);
process.stdout.write("style source artifacts are clean\n");

function generate(contract) {
  const manifestPath = resolve(root, `spec/sytui/${contract.name}.json`);
  const tsPath = resolve(
    root,
    `packages/sytui/src/${contract.directory}/generated/${contract.name}.ts`,
  );
  const rustPath = resolve(
    root,
    `crates/sytui-protocol/src/${contract.name.replaceAll("-", "_")}/generated.rs`,
  );
  const parsed = parseJsonStrict(readFileSync(manifestPath, "utf8"));
  if (!parsed.ok || !record(parsed.value)) throw new Error(`invalid ${contract.name} manifest`);
  const { manifestDigest: previousDigest, ...manifest } = parsed.value;
  if (
    manifest.contractId !== contract.id ||
    manifest.revision !== "0.1" ||
    manifest.hashAlgorithm !== "sha256" ||
    manifest.magic !== contract.magic
  ) {
    throw new Error(`unsupported ${contract.name} identity`);
  }
  for (const [group] of contract.groups) validateGroup(manifest[group], group);
  const digest = createHash("sha256").update(serializeCanonicalJson(manifest)).digest("hex");
  if (mode === "--check" && previousDigest !== digest)
    throw new Error(`${contract.name} digest is stale`);
  const output = mkdtempSync(resolve(tmpdir(), `sytui-${contract.name}-`));
  try {
    const generatedTs = resolve(output, `${contract.name}.ts`);
    const generatedRust = resolve(output, "generated.rs");
    const generatedManifest = resolve(output, `${contract.name}.json`);
    const header = `// Generated from spec/sytui/${contract.name}.json.\n`;
    let ts = `${header}export const ${contract.prefix}_DIGEST = ${JSON.stringify(digest)};\n`;
    ts += `export const ${contract.prefix}_REVISION = Object.freeze({ major: 0, minor: 1 });\n`;
    let rust = `${header}pub(super) const MAGIC: &[u8; 4] = b"${contract.magic}";\n`;
    rust += `pub(super) const DIGEST: [u8; 32] = [${Array.from(Buffer.from(digest, "hex")).join(",")}];\n`;
    rust += "pub(super) const MAJOR: u16 = 0;\npub(super) const MINOR: u16 = 1;\n";
    for (const [group, prefix] of contract.groups) {
      ts += `export const ${contract.prefix}_${constant(group)} = Object.freeze(${JSON.stringify(manifest[group])} as const);\n`;
      for (const [name, value] of Object.entries(manifest[group])) {
        rust += `pub(super) const ${prefix}_${constant(name)}: ${group === "limits" ? "usize" : "u8"} = ${String(value).replaceAll(/\B(?=(\d{3})+(?!\d))/gu, "_")};\n`;
      }
    }
    if (manifest.rootFields !== undefined) {
      const fields = renderRootFields(manifest, contract.prefix);
      ts += fields.ts;
      rust += fields.rust;
    }
    writeFileSync(generatedTs, ts);
    writeFileSync(generatedRust, rust);
    writeFileSync(
      generatedManifest,
      `${JSON.stringify({ ...manifest, manifestDigest: digest }, null, 2)}\n`,
    );
    execFileSync(
      resolve(root, "node_modules/.bin/oxfmt"),
      ["--config", resolve(root, ".oxfmtrc.json"), "--write", generatedTs, generatedManifest],
      { cwd: root, stdio: "inherit" },
    );
    execFileSync("rustfmt", ["--edition", "2021", generatedRust], { cwd: root, stdio: "inherit" });
    for (const [generated, checked] of [
      ...(contract.typescript === false ? [] : [[generatedTs, tsPath]]),
      [generatedRust, rustPath],
      [generatedManifest, manifestPath],
    ]) {
      const content = readFileSync(generated, "utf8");
      if (mode === "--check") {
        if (readFileSync(checked, "utf8") !== content)
          throw new Error(`${contract.name} artifacts are stale; run style-source:update`);
      } else {
        mkdirSync(dirname(checked), { recursive: true });
        writeFileSync(checked, content);
      }
    }
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}

function validateGroup(values, group) {
  if (
    !record(values) ||
    Object.values(values).some(
      (value) => !Number.isSafeInteger(value) || value <= 0 || value > 0xffffffff,
    )
  ) {
    throw new Error(`invalid style source ${group}`);
  }
  if (
    group !== "limits" &&
    (new Set(Object.values(values)).size !== Object.keys(values).length ||
      Object.values(values).some((value) => value > 255))
  ) {
    throw new Error(`invalid style source tags: ${group}`);
  }
}
function renderRootFields(manifest, prefix) {
  if (!record(manifest.rootFields) || !record(manifest.requiredFields))
    throw new Error("invalid style root schema");
  let ts = "";
  let rust = "";
  for (const [kind, fields] of Object.entries(manifest.rootFields)) {
    const required = manifest.requiredFields[kind];
    if (!record(fields) || !Array.isArray(required) || !/^[a-z]+$/u.test(kind))
      throw new Error("invalid style root fields");
    for (const [name, shape] of Object.entries(fields)) {
      if (
        !/^[a-zA-Z]+$/u.test(name) ||
        !["text", "record", "text-list", "text-or-text-list"].includes(shape)
      )
        throw new Error("invalid style field shape");
    }
    if (
      required.some((name) => typeof name !== "string" || !Object.hasOwn(fields, name)) ||
      new Set(required).size !== required.length
    )
      throw new Error("invalid required style fields");
    ts += `export const ${prefix}_${constant(kind)}_FIELDS = Object.freeze(${JSON.stringify(fields)} as const);\n`;
    ts += `export const ${prefix}_${constant(kind)}_REQUIRED = Object.freeze(${JSON.stringify(required)} as const);\n`;
    rust += `pub(super) const ${constant(kind)}_FIELDS: &[(&str, &str)] = &[${Object.entries(fields)
      .map(([name, shape]) => `(${JSON.stringify(name)},${JSON.stringify(shape)})`)
      .join(",")}];\n`;
    rust += `pub(super) const ${constant(kind)}_REQUIRED: &[&str] = &[${required.map((name) => JSON.stringify(name)).join(",")}];\n`;
  }
  return { ts, rust };
}
function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function constant(value) {
  return value
    .replaceAll(/([a-z])([A-Z])/gu, "$1_$2")
    .replaceAll("-", "_")
    .toUpperCase();
}
