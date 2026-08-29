import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const RUST_WORKSPACE_MANIFEST = "Cargo.toml";

function tomlSectionFields(source, section) {
  let activeSection = "";
  const fields = new Map();
  for (const line of source.split(/\r?\n/u)) {
    const header = /^\s*\[([^\]]+)\]\s*$/u.exec(line);
    if (header !== null) {
      activeSection = header[1];
      continue;
    }
    if (activeSection !== section) continue;
    const field = /^\s*([A-Za-z0-9_.-]+)\s*=\s*("[^"]*"|true|false)\s*(?:#.*)?$/u.exec(line);
    if (field !== null) fields.set(field[1], field[2]);
  }
  return fields;
}

export function assertRustLegalAssets(root) {
  const workspacePath = join(root, RUST_WORKSPACE_MANIFEST);
  if (!existsSync(workspacePath) || !statSync(workspacePath).isFile()) {
    throw new Error("release Rust workspace manifest is missing");
  }
  const workspaceSource = readFileSync(workspacePath, "utf8");
  const workspaceFields = tomlSectionFields(workspaceSource, "workspace.package");
  if (workspaceFields.get("license") !== '"MIT"') {
    throw new Error("release Rust workspace license is not MIT");
  }
  if (workspaceFields.get("publish") !== "false") {
    throw new Error("release Rust workspace is publishable");
  }
  const membersMatch = /^\s*members\s*=\s*\[([\s\S]*?)\]/mu.exec(workspaceSource);
  if (membersMatch === null) throw new Error("release Rust workspace members are missing");
  const members = [...membersMatch[1].matchAll(/"([^"\n]+)"/gu)].map((match) => match[1]);
  if (members.length === 0 || new Set(members).size !== members.length) {
    throw new Error("release Rust workspace members are malformed or duplicated");
  }
  for (const member of members) {
    const memberPath = resolve(root, member, "Cargo.toml");
    const relativeMemberPath = relative(root, memberPath);
    if (
      relativeMemberPath.startsWith(`..${sep}`) ||
      isAbsolute(relativeMemberPath) ||
      member.includes("*") ||
      !existsSync(memberPath) ||
      !statSync(memberPath).isFile()
    ) {
      throw new Error(`release Rust workspace member manifest is missing: ${member}`);
    }
    const fields = tomlSectionFields(readFileSync(memberPath, "utf8"), "package");
    if (fields.get("license.workspace") !== "true") {
      throw new Error(`release Rust package ${member} license is not inherited from the workspace`);
    }
    if (fields.get("publish.workspace") !== "true") {
      throw new Error(`release Rust package ${member} is publishable`);
    }
  }
}
