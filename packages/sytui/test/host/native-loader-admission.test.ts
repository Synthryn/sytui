import * as fs from "node:fs";

import { basename, join } from "node:path";
import { tmpdir } from "node:os";

import { afterAll, describe, expect, it, vi } from "vitest";
import {
  createNativeSession,
  loadNativeBinding,
  NATIVE_BUILD_CONFIGURATION,
  isLoadedNativeSession,
  resolveNativeArtifactPath,
} from "../../src/host/index.ts";
import {
  nativeSessionOptionalInputCapabilities,
  registerLoadedNativeSession,
  type NativeSessionHandle,
} from "../../src/host/native.ts";
import { verifyArtifactIntegrity } from "../../src/host/native-artifact.ts";

import { NATIVE_PROVENANCE_SCHEMA } from "../../src/host/native-provenance.ts";
import {
  testArtifactFailure,
  disposeNativeManifestFixture,
  importFixtureLoader,
  InheritedCapabilitySpoof,
  pendingInputDeadlineCapability,
  advanceInputCapability,
  eofCapability,
  signalCapability,
  compositionCapability,
  currentNativeArtifactCell,
  nativeOptionsForCell,
  requiredNativeIdentity,
  hasOptionalCompatibilityProvenance,
  statefulArtifactOptions,
  statefulFileArtifactUrl,
  objectPrototype,
  requireTestCallable,
  artifactIdentityGetter,
  patchedDefineProperty,
  patchedFreeze,
  forgeFrom,
  runNativeArtifactMismatch,
  runNativeAdmissionRace,
  runNativeManifestRace,
  runNativeManifestSymlink,
  runNativeLoadFailure,
} from "./native-support.ts";
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, readFileSync: vi.fn<typeof fs.readFileSync>(actual.readFileSync) };
});

describe("host native loader", () => {
  afterAll(disposeNativeManifestFixture);
  it("keeps native build metadata in the existing host package", () => {
    expect(NATIVE_BUILD_CONFIGURATION).toEqual({
      artifact: "dist/native/sytui-napi.node",
      crate: "sytui-napi",
      packageName: "@synthryn/sytui",
      contractId: "sytui.native.slice",
      contractRevision: "0.21",
      specRevision: "0.15",
      napiVersion: 4,
    });
    const currentCell = currentNativeArtifactCell();
    expect(basename(resolveNativeArtifactPath())).toBe(basename(currentCell.artifact));
  });

  it("rejects an integrity mismatch before loading the installed addon", () => {
    const result = runNativeArtifactMismatch();

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("rejected");
  });

  it("does not cache a binding when a verified input changes during admission", () => {
    const result = runNativeAdmissionRace();

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("race");
  });

  it.each(["package.json", "native-artifacts.json", "dist/native/manifest.json"])(
    "re-reads and rejects a manifest swapped after the first load (%s)",
    (manifestPath) => {
      const result = runNativeManifestRace(manifestPath);

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe("race");
    },
  );

  it.runIf(process.platform !== "win32")(
    "rejects a symlinked trust input before admission",
    async () => {
      const fixtureLoader = await importFixtureLoader();
      const options = { runtimeVersion: "22.22.1" };
      const artifactPath = fixtureLoader.resolveNativeArtifactPath(undefined, options);
      const attestationPath = `${artifactPath}.provenance.json`;
      const targetPath = `${attestationPath}.symlink-target-${process.pid}`;
      fs.renameSync(attestationPath, targetPath);
      try {
        fs.symlinkSync(targetPath, attestationPath);
        expect(() => fixtureLoader.loadNativeBinding(options)).toThrowError(/symbolic link/u);
      } finally {
        fs.rmSync(attestationPath, { force: true });
        fs.renameSync(targetPath, attestationPath);
      }
    },
  );

  it
    .runIf(process.platform !== "win32")
    .each(["package.json", "native-artifacts.json", "dist/native/manifest.json"])(
    "rejects a symlinked manifest before parsing (%s)",
    (manifestPath) => {
      const result = runNativeManifestSymlink(manifestPath);

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe("symlink");
    },
  );

  it("reads artifactPath once for the cache key and admission", () => {
    const artifactPath = resolveNativeArtifactPath(undefined, { runtimeVersion: "22.22.1" });
    const stateful = statefulArtifactOptions(artifactPath);

    expect(() => loadNativeBinding(stateful.options)).not.toThrow();
    expect(stateful.reads()).toBe(1);
  });

  it("rejects malformed selection fields before cold and warm cache lookup", () => {
    const runtimeVersion = "22.24.11";
    const malformedFields = [
      ["platform", process.platform],
      ["arch", process.arch],
      ["libc", "gnu"],
      ["runtime", "node"],
      ["runtimeVersion", runtimeVersion],
    ] as const;
    for (const [field, serialized] of malformedFields) {
      const malformed = { runtimeVersion };
      Object.defineProperty(malformed, field, {
        value: { toJSON: () => serialized },
      });
      expect(() => loadNativeBinding(malformed)).toThrowError(/primitive string|gnu or musl/u);
      expect(() => loadNativeBinding({ runtimeVersion })).not.toThrow();
      expect(() => loadNativeBinding(malformed)).toThrowError(/primitive string|gnu or musl/u);
    }
  });

  it("uses one normalized artifact URL for cold and warm admission", () => {
    const runtimeVersion = "22.24.12";
    const cacheEligible = hasOptionalCompatibilityProvenance();
    const artifactPath = resolveNativeArtifactPath(undefined, { runtimeVersion });
    const coldStateful = statefulFileArtifactUrl(artifactPath);
    const first = loadNativeBinding({ artifactPath: coldStateful, runtimeVersion });
    const warmStateful = statefulFileArtifactUrl(artifactPath);
    const repeated = loadNativeBinding({ artifactPath: warmStateful, runtimeVersion });
    expect(repeated === first).toBe(cacheEligible);
    expect(requiredNativeIdentity(repeated.artifactIdentity)).toEqual(
      requiredNativeIdentity(first.artifactIdentity),
    );
  });

  it("redacts private snapshot paths from native load failures", () => {
    const result = runNativeLoadFailure();

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("redacted");
  });

  it("loads the built Node-API artifact and disposes an opaque handle idempotently", () => {
    const artifactPath = resolveNativeArtifactPath();
    const currentCell = currentNativeArtifactCell();
    expect(fs.existsSync(artifactPath)).toBe(true);
    expect(fs.readFileSync(artifactPath).byteLength).toBeGreaterThan(0);

    const binding = loadNativeBinding();
    const session = createNativeSession();
    const constructed = new binding.NativeSession();
    expect(typeof binding.create).toBe("function");
    expect(isLoadedNativeSession(session)).toBe(true);
    expect(isLoadedNativeSession(constructed)).toBe(true);
    const identity = requiredNativeIdentity(binding.artifactIdentity);
    expect(identity.artifact).toBe(currentCell.artifact);
    expect(identity.cell).toBe(currentCell.id);
    expect(identity.target).toBe(currentCell.target);
    expect(identity.bytes).toBe(fs.readFileSync(artifactPath).byteLength);
    expect(identity.cell.length).toBeGreaterThan(0);
    expect(identity.compiler.length).toBeGreaterThan(0);
    expect(identity.profile.length).toBeGreaterThan(0);
    expect(identity.routeHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(identity.runtimeAbi).toBe(NATIVE_PROVENANCE_SCHEMA.runtimeAbi);
    expect(identity.sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(identity.sourceRevision).toMatch(/^[a-f0-9]{40}$/u);
    expect(identity.sourceTreeSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(identity.target.length).toBeGreaterThan(0);
    expect(session.artifactIdentity).toEqual(identity);
    expect(constructed.artifactIdentity).toEqual(identity);
    expect(Object.isExtensible(constructed)).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(constructed, "artifactIdentity")).toBe(true);
    expect(() =>
      Object.defineProperty(constructed, "artifactIdentity", { value: null }),
    ).toThrowError(/Cannot redefine property|not extensible/u);
    expect(session.isDisposed()).toBe(false);
    expect(constructed.isDisposed()).toBe(false);
    session.dispose();
    constructed.dispose();
    expect(session.isDisposed()).toBe(true);
    expect(constructed.isDisposed()).toBe(true);
    expect(() => session.dispose()).not.toThrow();
  });

  it.each([
    { options: { headless: true }, timeoutMs: 50 },
    { options: { headless: true, standaloneEscapeTimeoutMs: 125 }, timeoutMs: 125 },
  ])("transports the Rust Escape window $timeoutMs", ({ options, timeoutMs }) => {
    const session = createNativeSession(options);
    try {
      const deadline = requireTestCallable(
        nativeSessionOptionalInputCapabilities(session).pendingInputDeadline,
        "native deadline",
      );
      expect(session.feedInput(Uint8Array.of(0x1b))).toBe(0);
      expect(deadline.call(session)).toMatchObject({ pending: true, origin: "1", timeoutMs });
      expect(session.feedInput(Uint8Array.of(0x5b))).toBe(0);
      expect(deadline.call(session)).toMatchObject({
        pending: true,
        origin: "2",
        timeoutMs: 5_000,
      });
      expect(session.feedInput(Uint8Array.of(0x41, 0x1b))).toBe(1);
      expect(deadline.call(session)).toMatchObject({ pending: true, origin: "3", timeoutMs });
      expect(session.feedInput(Uint8Array.of(0x78))).toBe(1);
      expect(deadline.call(session)).toMatchObject({ pending: false, origin: "0" });
    } finally {
      session.dispose();
    }
  });

  it.each([0, -1, 0.5, Number.NaN, 0x1_0000_0000])(
    "rejects invalid standalone Escape timeout %s",
    (timeoutMs) => {
      expect(() => createNativeSession({ standaloneEscapeTimeoutMs: timeoutMs })).toThrow(
        "standaloneEscapeTimeoutMs must be a positive uint32",
      );
    },
  );

  it("snapshots only own callable native input capabilities", () => {
    const inherited = new InheritedCapabilitySpoof();
    registerLoadedNativeSession(inherited);
    expect(nativeSessionOptionalInputCapabilities(inherited).pendingInputDeadline).toBeUndefined();

    const nonCallable = { pendingInputDeadline: "spoof" };
    registerLoadedNativeSession(nonCallable);
    expect(
      nativeSessionOptionalInputCapabilities(nonCallable).pendingInputDeadline,
    ).toBeUndefined();

    const supported = {
      pendingInputDeadline: pendingInputDeadlineCapability,
      advanceInput: advanceInputCapability,
      eof: eofCapability,
      signal: signalCapability,
      composition: compositionCapability,
    };
    registerLoadedNativeSession(supported);
    const capabilities = nativeSessionOptionalInputCapabilities(supported);
    expect(capabilities.pendingInputDeadline).toBe(pendingInputDeadlineCapability);
    expect(capabilities.advanceInput).toBe(advanceInputCapability);
    expect(capabilities.eof).toBe(eofCapability);
    expect(capabilities.signal).toBe(signalCapability);
    expect(capabilities.composition).toBe(compositionCapability);

    Object.defineProperty(supported, "pendingInputDeadline", { value: "widened" });
    expect(capabilities.pendingInputDeadline).toBe(pendingInputDeadlineCapability);
  });

  it("reuses one admitted binding only for the same runtime request", () => {
    const cacheEligible = hasOptionalCompatibilityProvenance();
    const first = loadNativeBinding({ runtimeVersion: "22.23.2" });
    const repeated = loadNativeBinding({ runtimeVersion: "22.23.2" });
    expect(repeated === first).toBe(cacheEligible);
    expect(requiredNativeIdentity(repeated.artifactIdentity)).toEqual(
      requiredNativeIdentity(first.artifactIdentity),
    );
    expect(loadNativeBinding({ runtimeVersion: "22.22.1" })).not.toBe(first);
  });

  it("keeps cached binding reuse separate from fresh session state", () => {
    const binding = loadNativeBinding({ runtimeVersion: "22.23.2" });
    const first = binding.create({ headless: true });
    const second = binding.create({ headless: true });
    try {
      expect(second).not.toBe(first);
      expect(first.diagnostics()).toMatchObject({
        disposed: false,
        pendingEvents: 0,
        pendingInputEvents: 0,
        pendingOutputBytes: 0,
      });
      expect(second.diagnostics()).toMatchObject({
        disposed: false,
        pendingEvents: 0,
        pendingInputEvents: 0,
        pendingOutputBytes: 0,
      });
      first.dispose();
      expect(second.isDisposed()).toBe(false);
    } finally {
      first.dispose();
      second.dispose();
    }
  });

  it("keeps both session creation routes hardened after primordials are patched", () => {
    const options = nativeOptionsForCell(currentNativeArtifactCell());
    const originalDefineProperty = Object.defineProperty;
    const originalFreeze = Object.freeze;
    const sessions: Array<ReturnType<typeof createNativeSession>> = [];
    try {
      Object.defineProperty = patchedDefineProperty;
      Object.freeze = patchedFreeze;
      const binding = loadNativeBinding(options);
      const created = binding.create();
      const constructed = new binding.NativeSession();
      sessions.push(created, constructed);

      expect(Object.isExtensible(binding)).toBe(false);
      expect(Reflect.defineProperty(binding, "create", { value: null })).toBe(false);
      for (const session of sessions) {
        expect(Object.isExtensible(session)).toBe(false);
        expect(requiredNativeIdentity(session.artifactIdentity)).toEqual(
          requiredNativeIdentity(binding.artifactIdentity),
        );
        expect(Reflect.defineProperty(session, "artifactIdentity", { value: null })).toBe(false);
        expect(Reflect.set(session, "artifactIdentity", null)).toBe(false);
      }
      expect(Object.isFrozen(binding.NativeSession)).toBe(true);
      const constructorPrototype = objectPrototype(constructed);
      expect(Object.isFrozen(constructorPrototype)).toBe(true);
      expect(
        Reflect.defineProperty(constructorPrototype, "isDisposed", {
          value: () => true,
        }),
      ).toBe(false);
      expect(Reflect.set(constructorPrototype, "isDisposed", () => true)).toBe(false);
      expect(Reflect.set(binding.NativeSession, "prototype", Object.prototype)).toBe(false);
      for (const method of [
        "dispose",
        "close",
        "isDisposed",
        "commit",
        "drainEvents",
        "pendingEvents",
        "feedInput",
        "pendingInputDeadline",
        "advanceInput",
        "drainInputEvents",
        "pendingInputEvents",
        "resize",
        "drainOutput",
        "pendingOutput",
        "lastFrameRevision",
        "diagnostics",
        "setWakeHandler",
        "wakeCount",
      ]) {
        const descriptor = Object.getOwnPropertyDescriptor(constructed, method);
        expect(descriptor?.configurable, method).toBe(false);
        expect(descriptor?.writable, method).toBe(false);
      }

      const forgedBinding = forgeFrom(binding);
      expect(() => forgedBinding.create()).toThrowError(/invalid receiver/u);
      expect(() => binding.create.call(forgedBinding)).toThrowError(/invalid receiver/u);

      const forgedCreated = forgeFrom(created);
      expect(() => forgedCreated.isDisposed()).toThrowError(/invalid receiver/u);
      expect(() => created.isDisposed.call(forgedCreated)).toThrowError(/invalid receiver/u);
      expect(() => created.isDisposed.apply(forgedCreated, [])).toThrowError(/invalid receiver/u);

      const forgedConstructed = forgeFrom(constructed);
      expect(() => forgedConstructed.isDisposed()).toThrowError(/private member|invalid receiver/u);
      const derivedConstructed = forgeFrom(constructed, Reflect.getPrototypeOf(constructed));
      expect(() => derivedConstructed.isDisposed()).toThrowError(
        /private member|invalid receiver/u,
      );
      expect(() => forgedConstructed.artifactIdentity).toThrowError(
        /private member|invalid receiver/u,
      );
      expect(created.isDisposed()).toBe(false);
      expect(constructed.isDisposed()).toBe(false);
    } finally {
      Object.defineProperty = originalDefineProperty;
      Object.freeze = originalFreeze;
      for (const session of sessions) session.dispose();
    }
  });

  it("binds every constructed session operation to its own receiver", () => {
    const binding = loadNativeBinding();
    const first = new binding.NativeSession();
    const second = new binding.NativeSession();
    const methodCases: ReadonlyArray<{
      readonly args: readonly unknown[];
      readonly name: keyof NativeSessionHandle;
    }> = [
      { name: "dispose", args: [] },
      { name: "close", args: [] },
      { name: "isDisposed", args: [] },
      { name: "commit", args: [new Uint8Array()] },
      { name: "drainEvents", args: [1] },
      { name: "pendingEvents", args: [] },
      { name: "feedInput", args: [new Uint8Array()] },
      { name: "pendingInputDeadline", args: [] },
      { name: "advanceInput", args: ["0"] },
      { name: "drainInputEvents", args: [1] },
      { name: "pendingInputEvents", args: [] },
      { name: "resize", args: [20, 1] },
      { name: "drainOutput", args: [1] },
      { name: "pendingOutput", args: [] },
      { name: "lastFrameRevision", args: [] },
      { name: "diagnostics", args: [] },
      { name: "setWakeHandler", args: [null] },
      { name: "wakeCount", args: [] },
    ];
    const beforeFirst = first.diagnostics();
    const beforeSecond = second.diagnostics();

    try {
      for (const methodCase of methodCases) {
        for (const [owner, peer] of [
          [first, second],
          [second, first],
        ] as const) {
          const method = requireTestCallable(owner[methodCase.name], methodCase.name);
          expect(() => method.call(peer, ...methodCase.args)).toThrowError(/invalid receiver/u);
          expect(() => method.apply(peer, [...methodCase.args])).toThrowError(/invalid receiver/u);
        }
      }

      for (const [owner, peer] of [
        [first, second],
        [second, first],
      ] as const) {
        const getter = artifactIdentityGetter(owner);
        expect(() => getter.call(peer)).toThrowError(/invalid receiver/u);
        expect(() => getter.apply(peer, [])).toThrowError(/invalid receiver/u);
        expect(() => Reflect.get(owner, "artifactIdentity", peer)).toThrowError(
          /invalid receiver/u,
        );
      }

      expect(first.diagnostics()).toEqual(beforeFirst);
      expect(second.diagnostics()).toEqual(beforeSecond);
      expect(first.isDisposed()).toBe(false);
      expect(second.isDisposed()).toBe(false);
    } finally {
      first.dispose();
      second.dispose();
    }
  });

  it("rejects an undeclared artifact path before loading", () => {
    expect(() => loadNativeBinding({ artifactPath: "dist/native/missing.node" })).toThrowError(
      /manifest-declared artifact/u,
    );
  });

  it("rejects a tampered artifact and descriptors without an authenticated checksum", () => {
    const directory = fs.mkdtempSync(join(tmpdir(), "sytui-native-loader-"));
    const artifactPath = join(directory, "native.node");
    try {
      fs.writeFileSync(artifactPath, "native bytes");
      expect(() =>
        verifyArtifactIntegrity(
          artifactPath,
          { path: "dist/native/native.node", napiVersion: 4, sha256: "0".repeat(64) },
          testArtifactFailure,
        ),
      ).toThrowError(/checksum/u);
      expect(() =>
        verifyArtifactIntegrity(
          artifactPath,
          { path: "dist/native/native.node", napiVersion: 4 },
          testArtifactFailure,
        ),
      ).toThrowError(/authenticated checksum/u);
    } finally {
      fs.rmSync(directory, { force: true, recursive: true });
    }
  });

  it("rejects tampered and missing native attestation metadata", async () => {
    const fixtureLoader = await importFixtureLoader();
    const artifactPath = fixtureLoader.resolveNativeArtifactPath();
    const attestationPath = `${artifactPath}.provenance.json`;
    const original = fs.readFileSync(attestationPath, "utf8");
    try {
      fs.writeFileSync(
        attestationPath,
        original.replace(/"sha256": "[a-f0-9]{64}"/u, `"sha256": "${"0".repeat(64)}"`),
      );
      expect(() => fixtureLoader.loadNativeBinding()).toThrowError(/attestation/u);
      fs.rmSync(attestationPath);
      expect(() => fixtureLoader.loadNativeBinding()).toThrowError(/attestation/u);
    } finally {
      fs.writeFileSync(attestationPath, original);
    }
  });
});
