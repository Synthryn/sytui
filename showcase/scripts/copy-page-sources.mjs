import { cpSync, mkdirSync } from "node:fs";
import { APP_PAGES } from "../dist/pages.js";

// The Source panel shows an application page's own code, and the package ships only `dist`.
const source = new URL("../src/", import.meta.url);
const target = new URL("../dist/source/", import.meta.url);
mkdirSync(target, { recursive: true });
for (const { file } of APP_PAGES) {
  if (file !== undefined) cpSync(new URL(file, source), new URL(file, target));
}
