import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const REPOSITORY_ROOT = resolve(import.meta.dirname, "../../..");
const OXFMT_PACKAGE_PATH = resolve(REPOSITORY_ROOT, "node_modules/oxfmt/package.json");
const OXFMT_CONFIG_PATH = resolve(REPOSITORY_ROOT, ".oxfmtrc.json");

function assertRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("native provenance oxfmt package is malformed");
  return value;
}

export function prettyJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function formatGeneratedJson(path) {
  if (!existsSync(OXFMT_PACKAGE_PATH))
    throw new Error("native provenance requires the repository oxfmt dependency");
  let formatterPackage;
  try {
    formatterPackage = assertRecord(JSON.parse(readFileSync(OXFMT_PACKAGE_PATH, "utf8")));
  } catch (error) {
    throw new Error("native provenance could not read the oxfmt package", { cause: error });
  }
  const formatterBin =
    typeof formatterPackage.bin === "string" ? formatterPackage.bin : formatterPackage.bin?.oxfmt;
  if (typeof formatterBin !== "string")
    throw new Error("native provenance oxfmt package does not declare its CLI");
  const formatterCli = resolve(dirname(OXFMT_PACKAGE_PATH), formatterBin);
  execFileSync(process.execPath, [formatterCli, "--config", OXFMT_CONFIG_PATH, "--write", path], {
    cwd: REPOSITORY_ROOT,
    stdio: "inherit",
  });
}
