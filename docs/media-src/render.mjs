// Regenerates docs/public/media: `pnpm run build && pnpm --filter=sytui-showcase run build && pnpm media`.
// Needs vhs, ffmpeg and the virtual-kitty-shot renderer (VKSHOT=<skill directory>).
// SYTUI_PACKAGE=<directory> renders against an installed package instead of packages/sytui.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { build } from "esbuild";

const root = resolve(import.meta.dirname, "../..");
const sources = import.meta.dirname;
const media = join(root, "docs/public/media");
const vkshot = process.env.VKSHOT;
if (vkshot === undefined) throw new Error("set VKSHOT to the virtual-kitty-shot directory");
const sytui = realpathSync(process.env.SYTUI_PACKAGE ?? join(root, "packages/sytui"));
const work = mkdtempSync(join(tmpdir(), "sytui-media-"));

// A clean environment: the outer terminal, multiplexer or SSH session must not pick the route.
const env = {
  HOME: homedir(),
  PATH: [dirname(process.execPath), process.env.PATH].join(":"),
  COLORTERM: "truecolor",
  NODE_ENV: "production",
};

function link(name, target) {
  const path = join(work, "node_modules", name);
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(realpathSync(target), path);
}

function run(command, args) {
  execFileSync(command, args, { cwd: work, env, stdio: "inherit" });
}

/** Screenshot through the Kitty graphics route, scaled to README width. */
function still(name, [columns, rows], args) {
  const raw = join(work, `${name}.png`);
  run(join(vkshot, ".venv/bin/python"), [
    join(vkshot, "scripts/vkshot.py"),
    "--out",
    raw,
    "--cols",
    String(columns),
    "--rows",
    String(rows),
    "--settle",
    "2.5",
    "--cwd",
    work,
    "--",
    process.execPath,
    ...args,
  ]);
  run("ffmpeg", [
    "-loglevel",
    "error",
    "-y",
    "-i",
    raw,
    "-vf",
    "scale='min(1600,iw)':-1:flags=lanczos",
    join(media, `${name}.png`),
  ]);
}

try {
  link("sytui", sytui);
  link("@synthryn/sytui", sytui);
  link("react", dirname(createRequire(join(sytui, "package.json")).resolve("react/package.json")));
  for (const name of ["react-stately", "@internationalized/date"]) {
    link(name, join(root, "showcase/node_modules", name));
  }
  cpSync(join(root, "showcase/dist"), join(work, "sc"), { recursive: true });
  await build({
    entryPoints: [join(sources, "counter.tsx")],
    outfile: join(work, "counter.mjs"),
    bundle: true,
    packages: "external",
    format: "esm",
    platform: "node",
    jsx: "automatic",
    jsxImportSource: "@synthryn/sytui",
  });
  mkdirSync(media, { recursive: true });
  still("hero", [120, 34], ["sc/main.js", "editor-layout"]);
  still("date-picker", [120, 34], ["sc/main.js", "date-picker"]);
  still("settings-form", [120, 34], ["sc/main.js", "settings-form"]);
  run("vhs", [join(sources, "showcase.tape"), "-o", join(work, "raw.gif")]);
  run("ffmpeg", [
    "-loglevel",
    "error",
    "-y",
    "-i",
    join(work, "raw.gif"),
    "-vf",
    "fps=10,scale=1000:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=none",
    join(media, "showcase.gif"),
  ]);

  const files = ["hero.png", "date-picker.png", "settings-form.png", "showcase.gif"];
  const sizes = files.map((file) => statSync(join(media, file)).size);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  if (sizes.at(-1) > 3e6 || total > 15e6) throw new Error(`media over budget: ${sizes.join(", ")}`);
  process.stdout.write(
    `${files.map((file, i) => `${file} ${sizes[i]}`).join("\n")}\ntotal ${total}\n`,
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
