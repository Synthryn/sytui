// Draws a React element of plain tags with Chrome and the Tailwind version SyTUI uses.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "../..");

/** Chrome or Chromium on this machine, or undefined. `CHROME_PATH` names another one. */
export function findChrome() {
  const names = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];
  return [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ...(process.env.PATH ?? "")
      .split(":")
      .flatMap((directory) => names.map((name) => join(directory, name))),
  ].find((path) => path !== undefined && existsSync(path));
}

const escape = (text) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

function html(node, classes) {
  if (node === null || node === undefined) return "";
  if (typeof node === "string") return escape(node);
  if (Array.isArray(node)) return node.map((child) => html(child, classes)).join("");
  const { className = "", children } = node.props;
  for (const name of className.split(" ")) classes.add(name);
  return `<${node.type} class="${escape(className)}">${html(children, classes)}</${node.type}>`;
}

async function stylesheet(classes) {
  const require = createRequire(join(root, "packages/sytui/package.json"));
  const base = dirname(require.resolve("tailwindcss/package.json"));
  const { default: tailwind } = await import(pathToFileURL(require.resolve("tailwindcss")).href);
  const compiler = await tailwind.compile('@import "tailwindcss";', {
    base,
    loadStylesheet: async (id, from) => {
      const path = id === "tailwindcss" ? join(base, "index.css") : resolve(from, id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build([...classes]);
}

/**
 * A picture of `element` in a window of `width` by `height` CSS pixels, each `scale` device pixels
 * wide. The type is the Inter that SyTUI draws with, so that only the drawing differs.
 */
export async function browserPicture(chrome, element, { width, height, scale, work, output }) {
  const classes = new Set();
  const body = html(element, classes);
  const inter = join(root, "crates/sytui-engine-text/assets/fonts/Inter-Variable.ttf");
  const page = join(work, "page.html");
  writeFileSync(
    page,
    `<!doctype html><meta charset="utf-8"><style>
${await stylesheet(classes)}
@font-face { font-family: Inter; font-weight: 100 900; src: url("${pathToFileURL(inter).href}"); }
html, body { height: 100%; font-family: Inter; }
</style>${body}`,
  );
  execFileSync(
    chrome,
    [
      "--headless",
      "--disable-gpu",
      "--hide-scrollbars",
      `--user-data-dir=${join(work, "chrome")}`,
      `--force-device-scale-factor=${scale}`,
      `--window-size=${width},${height}`,
      `--screenshot=${output}`,
      pathToFileURL(page).href,
    ],
    { stdio: "ignore", timeout: 60_000 },
  );
}
