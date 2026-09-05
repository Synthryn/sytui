const GNU_PRODUCERS = Object.freeze({
  "aarch64-unknown-linux-gnu": Object.freeze({
    image:
      "quay.io/pypa/manylinux_2_28_aarch64@sha256:ad74e53b713f3b07d8c889c526dc0c6500da9827b45e38739570875fef52e28f",
    closureSha256: "b609ee872c5395e68840c987f87e640bd44316a49b6a502a1114b78123940f99",
    machine: "aarch64-redhat-linux",
    dynamicDependencies: Object.freeze([
      "libgcc_s.so.1",
      "libpthread.so.0",
      "libm.so.6",
      "libdl.so.2",
      "libc.so.6",
    ]),
  }),
  "x86_64-unknown-linux-gnu": Object.freeze({
    image:
      "quay.io/pypa/manylinux_2_28_x86_64@sha256:53390351aeb4688114b02c36a23b3e6ce1166ee9b7afc5df1a4f776354fc764c",
    closureSha256: "890d09395314a3f3a40a8d13d85493a6a1a92da7b7d97bff3d545a027998cd9a",
    machine: "x86_64-redhat-linux",
    dynamicDependencies: Object.freeze([
      "libgcc_s.so.1",
      "libpthread.so.0",
      "libm.so.6",
      "libdl.so.2",
      "libc.so.6",
      "ld-linux-x86-64.so.2",
    ]),
  }),
});

export function assertPackagedGnuProducers(cargo, assertExactKeys, assertSafeRelativePathValue) {
  const configurations = assertExactKeys(
    cargo.gnuTargetConfigurations,
    Object.keys(GNU_PRODUCERS),
    "schema Cargo GNU target configurations",
  );
  for (const [target, configuration] of Object.entries(configurations)) {
    const expected = GNU_PRODUCERS[target];
    const targetConfiguration = assertExactKeys(
      configuration,
      ["producer", "dynamicDependencies"],
      `schema Cargo GNU target configuration ${target}`,
    );
    const producer = assertExactKeys(
      targetConfiguration.producer,
      [
        "image",
        "closureSha256",
        "gccVersion",
        "binutilsVersion",
        "glibcBaseline",
        "machine",
        "driver",
        "readelf",
        "linkerWrapper",
        "archivePaths",
        "requiredPaths",
      ],
      `schema Cargo GNU target producer ${target}`,
    );
    if (
      producer.image !== expected.image ||
      producer.closureSha256 !== expected.closureSha256 ||
      producer.gccVersion !== "8.5.0" ||
      producer.binutilsVersion !== "2.30" ||
      producer.glibcBaseline !== "2.28" ||
      producer.machine !== expected.machine ||
      producer.driver !== "usr/bin/gcc" ||
      producer.readelf !== "usr/bin/readelf" ||
      producer.linkerWrapper !== "packages/sytui-host-node/scripts/gnu-producer-linker.sh" ||
      !Array.isArray(producer.archivePaths) ||
      producer.archivePaths.length === 0 ||
      !Array.isArray(producer.requiredPaths) ||
      producer.requiredPaths.length === 0 ||
      producer.requiredPaths.some((path) => !producer.archivePaths.includes(path)) ||
      JSON.stringify(targetConfiguration.dynamicDependencies) !==
        JSON.stringify(expected.dynamicDependencies)
    ) {
      throw new Error(`packed native provenance schema Cargo GNU target ${target} is invalid`);
    }
    assertSafeRelativePathValue(producer.archivePaths, `GNU producer archive paths ${target}`);
    assertSafeRelativePathValue(producer.requiredPaths, `GNU producer required paths ${target}`);
  }
}
