const WINDOWS_MSVC_POLICY = Object.freeze({
  codeSigning: {
    eku: "1.3.6.1.5.5.7.3.3",
    rootSha256: ["847df6a78497943f27fc72eb93f9a637320a02b561d0a91b09e87a7807ed7c61"],
  },
  driverFiles: [
    "dumpbin.exe",
    "link.exe",
    "msobj140.dll",
    "mspdbcore.dll",
    "msvcdis140.dll",
    "msvcp140.dll",
    "msvcp140_1.dll",
    "msvcp140_atomic_wait.dll",
    "pgodb140.dll",
    "tbbmalloc.dll",
    "vcruntime140.dll",
    "vcruntime140_1.dll",
  ],
  msvcLibraries: ["msvcrt.lib", "vcruntime.lib"],
  sdkUmLibraries: [
    "synchronization.lib",
    "dbghelp.lib",
    "kernel32.lib",
    "ntdll.lib",
    "userenv.lib",
    "ws2_32.lib",
  ],
  sdkUcrtLibraries: ["ucrt.lib"],
  targets: {
    "aarch64-pc-windows-msvc": { host: "Hostarm64", arch: "arm64", machine: 43_620 },
    "x86_64-pc-windows-msvc": { host: "Hostx64", arch: "x64", machine: 34_404 },
  },
});

export function assertPackagedWindowsMsvc(build, assertExactKeys, canonicalJson) {
  const windowsMsvc = assertExactKeys(
    build.windowsMsvc,
    [
      "codeSigning",
      "driverFiles",
      "msvcLibraries",
      "sdkUmLibraries",
      "sdkUcrtLibraries",
      "targets",
    ],
    "schema Windows MSVC policy",
  );
  if (canonicalJson(windowsMsvc) !== canonicalJson(WINDOWS_MSVC_POLICY)) {
    throw new Error("packed native provenance schema Windows MSVC policy is invalid");
  }
}
