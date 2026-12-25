import { cpSync, mkdirSync, readdirSync } from "node:fs";

// The Source panel shows each page's own code, and the package ships only `dist`.
const source = new URL("../src/", import.meta.url);
const target = new URL("../dist/source/", import.meta.url);
mkdirSync(target, { recursive: true });
for (const file of readdirSync(source)) {
  if (file.endsWith(".tsx")) cpSync(new URL(file, source), new URL(file, target));
}
