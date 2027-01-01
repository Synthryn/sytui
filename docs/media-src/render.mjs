// `pnpm media` builds the packages and makes every picture in docs/public/media, or in
// the directory it is given.
// SyTUI draws each one on the Kitty graphics route: `capture` runs app.mjs behind a scripted
// terminal and resvg rasterises what it shows, the cell text in the engine's bundled monospace
// font. One picture is Chrome's, for comparison with SyTUI's of the same page. That one needs Chrome
// and the animation needs ffmpeg; without them the other pictures are made and the command fails
// naming what is missing.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import { browserPicture, findChrome } from "./browser.mjs";
import { PAGE } from "./from-web-page.mjs";

// The cell size SyTUI draws at: the pixels of every picture but the link preview.
const CELL = [12, 24];
/** The page of docs/guides/from-web.md, in cells of that size and in CSS pixels at 8 x 16 a cell. */
const WEB_PAGE = { cells: [64, 24], width: 512, height: 384, scale: CELL[0] / 8 };

const root = resolve(import.meta.dirname, "../..");
const media = resolve(process.argv[2] ?? join(root, "docs/public/media"));
const app = join(import.meta.dirname, "app.mjs");
const fonts = join(root, "crates/sytui-engine-text/assets/fonts");

const { capture } = await import("@synthryn/sytui/testing/pixels");
const { COMPONENT_DOCS } = await import(pathToFileURL(join(root, "showcase/dist/index.js")).href);

// The caller's settings must not pick the route or the look.
for (const name of Object.keys(process.env)) {
  if (name.startsWith("SYTUI_")) Reflect.deleteProperty(process.env, name);
}

const work = mkdtempSync(join(tmpdir(), "sytui-media-"));

/** node-pty 1.1.0 ships its macOS spawn helper without the execute bit, so a copy gets it. */
async function loadPty() {
  const require = createRequire(join(root, "packages/sytui/package.json"));
  const source = dirname(require.resolve("node-pty/package.json"));
  const copy = join(work, "node-pty");
  cpSync(source, copy, { recursive: true });
  const helper = join(copy, `prebuilds/darwin-${process.arch}/spawn-helper`);
  if (process.platform === "darwin" && existsSync(helper)) chmodSync(helper, 0o755);
  return (await import(pathToFileURL(join(copy, "lib/index.js")).href)).default;
}

const fontOptions = {
  fontFiles: readdirSync(fonts)
    .filter((file) => !file.startsWith("Inter"))
    .map((file) => join(fonts, file)),
  // For the few symbols the bundled fonts lack, such as the icons of a sidebar.
  loadSystemFonts: true,
  defaultFontFamily: "JetBrains Mono",
  monospaceFamily: "JetBrains Mono",
};

const BRAILLE_TEXT = new RegExp(
  String.raw`<text x="(\d+)" y="([\d.]+)" fill="([^"]+)"[^>]*>([\u2800-\u28ff])</text>`,
  "gu",
);

/** Braille cells, the spinner's frames, as dots: terminals draw these themselves, fonts often not. */
function braille(svg) {
  const cell = Number(/font-size="([\d.]+)"/u.exec(svg)?.[1]) / 0.8;
  return svg.replaceAll(BRAILLE_TEXT, (_, x, baseline, fill, character) => {
    const bits = character.codePointAt(0) - 0x2800;
    // Dots 1-3 and 7 run down the left column, 4-6 and 8 down the right one.
    return [0, 1, 2, 6, 3, 4, 5, 7]
      .map((bit, at) =>
        (bits >> bit) & 1
          ? `<circle cx="${Number(x) + (cell / 8) * (at < 4 ? 1 : 3)}" cy="${Number(baseline) - cell * 0.8 + (cell / 8) * (2 * (at % 4) + 1)}" r="${cell / 16}" fill="${fill}"/>`
          : "",
      )
      .join("");
  });
}

const render = (svg) => new Resvg(braille(svg), { font: fontOptions }).render();

/** Cuts the SVG down to what differs from its top left pixel, with a margin around it. */
function cropped(svg, margin) {
  const { width, height, pixels } = render(svg);
  const ground = pixels.readUInt32LE(0);
  let [left, top, right, bottom] = [width, height, 0, 0];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (pixels.readUInt32LE((y * width + x) * 4) === ground) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
    }
  }
  if (right === 0) throw new Error("the picture is blank");
  left = Math.max(0, left - margin);
  top = Math.max(0, top - margin);
  const size = [Math.min(width, right + margin) - left, Math.min(height, bottom + margin) - top];
  return svg.replace(
    /width="\d+" height="\d+" viewBox="[^"]*"/u,
    `width="${size[0]}" height="${size[1]}" viewBox="${left} ${top} ${size[0]} ${size[1]}"`,
  );
}

async function open(picture, [columns, rows], [width, height], pty) {
  const session = await capture(app, {
    columns,
    rows,
    cell: { width, height },
    env: { NODE_ENV: "production", SYTUI_MEDIA_PICTURE: picture },
    pty,
  });
  await session.settled();
  return session;
}

/** Components whose example starts closed, and the input that opens it. */
const OPENS = {
  "command-palette": ["\r"],
  dialog: ["\r"],
  menu: ["\r"],
  popover: ["\r"],
  sheet: ["\r"],
  // Focus has to arrive by the keyboard: to the trigger's ring, on to app.mjs's blank stop, and back.
  tooltip: ["\t", "\t", "\t"],
};

/**
 * A dialog stands in the middle of the screen, far below its trigger, so cropping to what is drawn
 * would put it at the bottom. Its picture is the whole of a window it fills well.
 */
const WINDOWS = { dialog: [48, 18] };

async function still(file, picture, size, cell, pty, margin, keys = []) {
  const session = await open(picture, size, cell, pty);
  try {
    for (const key of keys) {
      await session.input(key);
    }
    if (keys.length > 0) {
      // A slide or a tooltip's delay ends after the screen first settles.
      await setTimeout(2000);
      await session.settled();
    }
    const svg = session.renderToSvg();
    const path = join(media, file);
    writeFileSync(path, render(margin === undefined ? svg : cropped(svg, margin)).asPng());
    process.stdout.write(`${file} ${statSync(path).size}\n`);
  } finally {
    await session.close();
  }
}

/** Opens the date field and the settings form from the editor layout by searching for them. */
async function animation(pty) {
  const session = await open("page:editor-layout", [100, 30], CELL, pty);
  const frames = [];
  const shot = (seconds) => {
    const file = join(work, `frame-${frames.length}.png`);
    writeFileSync(file, render(session.renderToSvg()).asPng());
    frames.push(`file '${file}'\nduration ${seconds}`);
  };
  const type = async (text) => {
    for (const key of text) {
      await session.input(key);
      shot(0.12);
    }
  };
  const press = async (key, seconds) => {
    await session.input(key);
    shot(seconds);
  };
  try {
    shot(1.5);
    await type("date");
    await press("\r", 2);
    await press("\u001b", 0.5);
    await type("settings");
    await press("\r", 2.5);
  } finally {
    await session.close();
  }
  // The concat demuxer drops the last duration unless its file is named once more.
  frames.push(frames.at(-1).split("\n")[0]);
  const list = join(work, "frames.txt");
  writeFileSync(list, `${frames.join("\n")}\n`);
  const output = join(media, "showcase.gif");
  execFileSync("ffmpeg", [
    "-loglevel",
    "error",
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    list,
    "-vf",
    "split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=none",
    "-fps_mode",
    "vfr",
    output,
  ]);
  process.stdout.write(`showcase.gif ${statSync(output).size}\n`);
}

try {
  const pty = await loadPty();
  const components = join(media, "components");
  rmSync(components, { recursive: true, force: true });
  mkdirSync(components, { recursive: true });

  await still("hero.png", "page:editor-layout", [120, 34], CELL, pty);
  await still("date-picker.png", "page:date-picker", [120, 34], CELL, pty);
  await still("settings-form.png", "page:settings-form", [120, 34], CELL, pty);
  // 1200 x 630, the size link previews ask for.
  await still("social.png", "page:editor-layout", [120, 30], [10, 21], pty);
  await still("sizing-right.png", "sizing:right", [70, 10], CELL, pty, 16);
  await still("sizing-wrong.png", "sizing:wrong", [70, 10], CELL, pty, 16);
  await still("from-web-terminal.png", "web:page", WEB_PAGE.cells, CELL, pty);
  for (const { slug } of COMPONENT_DOCS) {
    const file = `components/${slug}.png`;
    const window = WINDOWS[slug];
    const margin = window === undefined ? 16 : undefined;
    await still(file, `demo:${slug}`, window ?? [72, 48], CELL, pty, margin, OPENS[slug]);
  }

  const chrome = findChrome();
  if (chrome === undefined) {
    process.stderr.write(
      "from-web-browser.png was not made: install Chrome, or name one in CHROME_PATH\n",
    );
    process.exitCode = 1;
  } else {
    const output = join(media, "from-web-browser.png");
    await browserPicture(chrome, PAGE, { ...WEB_PAGE, work, output });
    process.stdout.write(`from-web-browser.png ${statSync(output).size}\n`);
  }
  if (spawnSync("ffmpeg", ["-version"]).status === 0) await animation(pty);
  else {
    process.stderr.write(
      "showcase.gif was not made: install ffmpeg (`brew install ffmpeg` or `apt install ffmpeg`)\n",
    );
    process.exitCode = 1;
  }

  const total = readdirSync(media, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .reduce((sum, entry) => sum + statSync(join(entry.parentPath, entry.name)).size, 0);
  process.stdout.write(`total ${total}\n`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
