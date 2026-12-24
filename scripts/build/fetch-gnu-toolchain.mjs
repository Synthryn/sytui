#!/usr/bin/env node
// Unpacks the pinned manylinux producer closure without Docker. Only the listed paths are kept; the
// native build still authenticates the tree against its pinned digest.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, writeSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import provenanceSchema from "../../packages/sytui/native-provenance-schema.json" with { type: "json" };

const ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");
const MACHINES = { x64: ["x86_64", "amd64"], arm64: ["aarch64", "arm64"] };
const RETRIES = 20;

export function producerFor(arch = process.arch) {
  const machine = MACHINES[arch];
  if (machine === undefined) throw new Error(`no pinned GNU toolchain for ${arch}`);
  return {
    ...provenanceSchema.build.cargo.gnuTargetConfigurations[`${machine[0]}-unknown-linux-gnu`]
      .producer,
    platform: machine[1],
  };
}

function tar(args) {
  const result = spawnSync("tar", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(`tar failed: ${result.error?.message ?? result.stderr}`);
  }
  return result.stdout;
}

function unpack(layer, wanted, destination) {
  const present = new Set();
  for (const line of tar(["-tzf", layer]).split("\n")) {
    const name = line.replace(/\/$/u, "");
    const path = wanted.find((entry) => name === entry || name.startsWith(`${entry}/`));
    if (path === undefined) continue;
    if (basename(name).startsWith(".wh.")) throw new Error(`layer whiteout not handled: ${name}`);
    present.add(path);
  }
  // tar fails on a name the archive lacks, so each layer is asked only for what it holds.
  if (present.size > 0) tar(["-xzf", layer, "-C", destination, ...present]);
  return present.size;
}

export async function fetchGnuToolchain({
  destination,
  producer = producerFor(),
  fetch = globalThis.fetch,
  log = (line) => process.stdout.write(`${line}\n`),
}) {
  const [name, digest] = producer.image.split("@");
  const host = name.slice(0, name.indexOf("/"));
  const repository = name.slice(host.length + 1);
  const { token } = await (
    await fetch(`https://${host}/v2/auth?service=${host}&scope=repository:${repository}:pull`)
  ).json();

  async function get(path, offset = 0) {
    const headers = { accept: ACCEPT, authorization: `Bearer ${token}` };
    if (offset > 0) headers.range = `bytes=${offset}-`;
    const response = await fetch(`https://${host}/v2/${repository}/${path}`, { headers });
    if (!response.ok) throw new Error(`${host} answered ${response.status} for ${path}`);
    if (offset > 0 && response.status !== 206) throw new Error(`${host} ignored the resume range`);
    return response;
  }

  async function manifest(reference) {
    const body = Buffer.from(await (await get(`manifests/${reference}`)).arrayBuffer());
    if (`sha256:${createHash("sha256").update(body).digest("hex")}` !== reference) {
      throw new Error(`manifest digest mismatch: ${reference}`);
    }
    return JSON.parse(body.toString("utf8"));
  }

  async function download({ digest: layerDigest, size }, path) {
    const hash = createHash("sha256");
    const file = openSync(path, "w");
    let written = 0;
    try {
      for (let attempt = 0; written < size; attempt += 1) {
        try {
          for await (const chunk of (await get(`blobs/${layerDigest}`, written)).body) {
            hash.update(chunk);
            for (let done = 0; done < chunk.length;) {
              done += writeSync(file, chunk, done);
            }
            written += chunk.length;
          }
        } catch (error) {
          if (attempt >= RETRIES) throw error;
          log(`  retrying at ${Math.round(written / 1e6)} MB: ${error.message}`);
        }
        if (written < size && attempt >= RETRIES) throw new Error(`layer is short: ${layerDigest}`);
      }
    } finally {
      closeSync(file);
    }
    if (`sha256:${hash.digest("hex")}` !== layerDigest) {
      throw new Error(`layer digest mismatch: ${layerDigest}`);
    }
  }

  let image = await manifest(digest);
  if (image.manifests !== undefined) {
    const entry = image.manifests.find(
      (candidate) => candidate.platform.architecture === producer.platform,
    );
    if (entry === undefined) throw new Error(`image has no ${producer.platform} manifest`);
    image = await manifest(entry.digest);
  }
  const wanted = producer.archivePaths.map((path) => path.replace(/^\/+|\/+$/gu, ""));
  mkdirSync(destination, { recursive: true });
  // The digest of the tree includes file modes, so extract under the usual mask.
  const mask = process.umask(0o022);
  const temporary = mkdtempSync(`${resolve(destination)}.layers-`);
  try {
    for (const [index, layer] of image.layers.entries()) {
      const path = join(temporary, "layer.tar.gz");
      await download(layer, path);
      const kept = unpack(path, wanted, destination);
      log(
        `layer ${index + 1}/${image.layers.length}: ${Math.round(layer.size / 1e6)} MB, ${kept} listed paths`,
      );
    }
  } finally {
    process.umask(mask);
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [target, ...rest] = process.argv.slice(2);
    if (target === undefined || rest.length > 0) {
      throw new Error("usage: pnpm run toolchain:gnu <empty directory>");
    }
    const producer = producerFor();
    const destination = resolve(process.env.INIT_CWD ?? process.cwd(), target);
    await fetchGnuToolchain({ destination, producer });
    process.stdout.write(
      `export SYTUI_GNU_TOOLCHAIN_ROOT=${destination}\nexport SYTUI_GNU_MACHINE=${producer.machine}\n`,
    );
  } catch (error) {
    process.stderr.write(
      `toolchain:gnu: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
