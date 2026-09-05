import assert from "node:assert/strict";
import test from "node:test";

import {
  rewriteMuslNodeLinkerArguments,
  runMuslNodeLinker,
} from "../../sytui-host-node/scripts/musl-node-linker.mjs";
import {
  cargoTargetLinkerEnvironment,
  deterministicLinkerFlags,
} from "../../sytui-host-node/scripts/build-native.mjs";

test("musl Node linker performs only the declared unwind replacement", () => {
  assert.match(
    deterministicLinkerFlags({ target: "aarch64-unknown-linux-musl" }),
    /^-C target-feature=-crt-static -C linker=.*\/musl-node-linker\.mjs$/u,
  );
  assert.deepEqual(cargoTargetLinkerEnvironment({ target: "x86_64-unknown-linux-musl" }), {
    CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER: "/usr/bin/x86_64-linux-musl-gcc",
  });
  assert.deepEqual(cargoTargetLinkerEnvironment({ target: "x86_64-unknown-linux-gnu" }), {});
  const linkerArguments = [
    "-shared",
    "object.o",
    "-Wl,-Bdynamic",
    "-lgcc_s",
    "-lc",
    "-nodefaultlibs",
  ];
  assert.deepEqual(rewriteMuslNodeLinkerArguments(linkerArguments, "x86_64-unknown-linux-musl"), [
    "-shared",
    "object.o",
    "-Wl,-Bdynamic",
    "/usr/lib/x86_64-linux-gnu/libgcc_s.so.1",
    "-lc",
    "-nodefaultlibs",
  ]);
  const calls = [];
  assert.equal(
    runMuslNodeLinker(linkerArguments, "x86_64-unknown-linux-musl", (path, args, options) => {
      calls.push({ path, args, options });
      return { status: 0 };
    }),
    0,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/usr/bin/x86_64-linux-musl-gcc");
  assert.deepEqual(
    calls[0].args,
    rewriteMuslNodeLinkerArguments(linkerArguments, "x86_64-unknown-linux-musl"),
  );
  for (const unexpected of [
    linkerArguments.filter((argument) => argument !== "-shared"),
    [...linkerArguments, "-lgcc_s"],
    [...linkerArguments, "-static"],
    [...linkerArguments, "-lgcc"],
  ]) {
    assert.throws(() => rewriteMuslNodeLinkerArguments(unexpected, "x86_64-unknown-linux-musl"));
  }
  assert.throws(() => rewriteMuslNodeLinkerArguments(linkerArguments, "unknown"));
  assert.throws(() => runMuslNodeLinker(linkerArguments, "armv7-unknown-linux-musleabihf"));
});
