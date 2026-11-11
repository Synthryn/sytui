import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { basename } from "node:path";
import { resolveNativeArtifactPath } from "../../dist/host/native-loader.js";

assert.equal(process.platform, "win32");
const artifactPath = resolveNativeArtifactPath();
assert.equal(basename(artifactPath), `sytui-napi-win32-${process.arch}.node`);
const binding = createRequire(import.meta.url)(artifactPath);
assert.equal(typeof binding.create, "function");
const session = binding.create();
assert.equal(typeof session.dispose, "function");
session.dispose();
process.stdout.write("windows native loader: ok\n");
