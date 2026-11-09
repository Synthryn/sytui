#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export function validateReactCatalogue(names, bindings, pending, publicExports) {
  const declared = new Set(names);
  const covered = [...bindings, ...pending];
  if (new Set(covered).size !== covered.length) {
    throw new Error(
      "React catalogue bindings and pending declarations must be unique and disjoint",
    );
  }
  for (const name of covered) {
    if (!declared.has(name)) throw new Error(`unknown React catalogue declaration: ${name}`);
  }
  for (const name of names) {
    if (!covered.includes(name))
      throw new Error(`catalogue declaration lacks a React binding: ${name}`);
  }
  for (const name of bindings) {
    if (!publicExports.includes(name))
      throw new Error(`React catalogue binding is not exported: ${name}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL("../../", import.meta.url);
  const { components } = JSON.parse(
    readFileSync(new URL("spec/sytui/component-catalogue.json", root), "utf8"),
  );
  const pending = JSON.parse(
    readFileSync(new URL("packages/sytui-react/catalogue-pending.json", root), "utf8"),
  );
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--eval",
      `
    import { catalogueBindings } from "./packages/sytui-react/src/catalogue.ts";
    import * as facade from "./packages/sytui-react/src/index.ts";
    process.stdout.write(JSON.stringify({ bindings: Object.keys(catalogueBindings), publicExports: Object.keys(facade) }));
  `,
    ],
    { cwd: root, encoding: "utf8" },
  );
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0)
    throw new Error(`unable to inspect React catalogue bindings: ${result.stderr}`);
  const { bindings, publicExports } = JSON.parse(result.stdout);
  validateReactCatalogue(
    components.map(({ name }) => name),
    bindings,
    pending,
    publicExports,
  );
  process.stdout.write(
    `React catalogue: ${bindings.length}/${components.length} bound; ${pending.length} explicitly pending\n`,
  );
}
