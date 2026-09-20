import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  assertExistingPackage,
  assertRepositoryIdentity,
  authoritativePackageInventory,
  authoritativePackageVersions,
  buildPublishPlan,
  dependencyFirstOrder,
  GITHUB_PACKAGE_NAMES,
  GITHUB_PACKAGES_REGISTRY,
  parseArguments,
  parseRepository,
  publishedPackageNames,
  transformManifest,
} from "./github-packages-publish.mjs";

const SOURCE_REVISION = "a".repeat(40);
const DIGEST = "b".repeat(64);
const INTEGRITY = `sha512-${Buffer.from("candidate-bytes").toString("base64")}`;
const ROOT = resolve(import.meta.dirname, "..");
const REPOSITORY = "acme/sytui";
const PUBLISHED_NAMES = publishedPackageNames("acme");

function sourceEntries() {
  const entries = new Map();
  for (const name of GITHUB_PACKAGE_NAMES) {
    const directory = name === "sytui" ? "sytui" : `sytui-${name.slice("@sytui/".length)}`;
    entries.set(name, {
      directory: join(ROOT, "packages", directory),
      manifest: JSON.parse(readFileSync(join(ROOT, "packages", directory, "package.json"), "utf8")),
    });
  }
  return entries;
}

void test("maps every closure package into the repository owner scope", () => {
  assert.deepEqual(
    PUBLISHED_NAMES,
    GITHUB_PACKAGE_NAMES.map((name) => `@acme/${name.replace(/^@sytui\//u, "")}`),
  );
  assert.deepEqual(parseRepository(REPOSITORY), {
    owner: "acme",
    name: "sytui",
    value: REPOSITORY,
  });
  assert.throws(() => parseRepository("other/repo/extra"), /repository is invalid/u);
  assert.throws(
    () => assertRepositoryIdentity(REPOSITORY, "other/repository"),
    /repository mismatch/u,
  );
});

void test("rewrites only staging metadata and exact internal dependency names", () => {
  const source = sourceEntries().get("@sytui/extension-host").manifest;
  const transformed = transformManifest({
    manifest: source,
    originalName: "@sytui/extension-host",
    publishedName: "@acme/extension-host",
    owner: "acme",
    repository: parseRepository(REPOSITORY),
    version: "0.0.0",
  });
  assert.equal(source.name, "@sytui/extension-host");
  assert.equal(source.private, true);
  assert.equal(transformed.name, "@acme/extension-host");
  assert.equal(transformed.private, undefined);
  assert.deepEqual(transformed.repository, {
    type: "git",
    url: "https://github.com/acme/sytui.git",
  });
  assert.equal(transformed.dependencies["@acme/core"], "0.0.0");
  assert.equal(transformed.dependencies["@sytui/core"], undefined);
  assert.throws(
    () =>
      transformManifest({
        manifest: source,
        originalName: "@sytui/extension-host",
        publishedName: "@other/extension-host",
        owner: "other",
        repository: parseRepository(REPOSITORY),
        version: "0.0.0",
      }),
    /owner mismatch/u,
  );
});

void test("emits deterministic dependency-first order with exact pins", () => {
  const order = dependencyFirstOrder(sourceEntries(), "0.0.0");
  assert.equal(new Set(order).size, GITHUB_PACKAGE_NAMES.length);
  const positions = new Map(order.map((name, index) => [name, index]));
  for (const [name, entry] of sourceEntries()) {
    for (const field of [
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
      "devDependencies",
    ]) {
      for (const dependency of Object.keys(entry.manifest[field] ?? {})) {
        if (!positions.has(dependency)) continue;
        assert.ok(positions.get(dependency) < positions.get(name), `${dependency} before ${name}`);
      }
    }
  }
});

void test("rejects an existing package version mismatch", () => {
  assert.throws(
    () =>
      assertExistingPackage({
        name: "@acme/sytui",
        version: "0.0.0",
        integrity: INTEGRITY,
        existing: {
          name: "@acme/sytui",
          version: "0.0.1",
          dist: { integrity: INTEGRITY },
        },
      }),
    /existing version mismatch/u,
  );
});

void test("rejects changed bytes for an immutable existing version", () => {
  assert.throws(
    () =>
      assertExistingPackage({
        name: "@acme/sytui",
        version: "0.0.0",
        integrity: INTEGRITY,
        existing: {
          name: "@acme/sytui",
          version: "0.0.0",
          dist: { integrity: "sha512-different" },
        },
      }),
    /bytes differ/u,
  );
  assert.equal(
    assertExistingPackage({
      name: "@acme/sytui",
      version: "0.0.0",
      integrity: INTEGRITY,
      existing: { name: "@acme/sytui", version: "0.0.0", dist: { integrity: INTEGRITY } },
    }),
    "existing",
  );
  assert.equal(
    assertExistingPackage({ name: "@acme/sytui", version: "0.0.0", integrity: INTEGRITY }),
    "new",
  );
});

void test("requires independently authenticated authoritative namespace inventory", () => {
  const calls = [];
  const request = ({ url }) => {
    calls.push(url);
    if (url.includes("/versions?")) {
      return { status: 200, body: JSON.stringify([{ name: "0.0.0" }]) };
    }
    return { status: 200, body: JSON.stringify([{ name: "@acme/sytui" }]) };
  };
  const inventory = authoritativePackageInventory({
    repository: REPOSITORY,
    token: "token",
    apiBase: "https://api.github.invalid",
    request,
  });
  assert.equal(inventory.has("@acme/sytui"), true);
  const versions = authoritativePackageVersions({
    repository: REPOSITORY,
    packageName: "@acme/sytui",
    token: "token",
    apiBase: "https://api.github.invalid",
    request,
  });
  assert.deepEqual([...versions], ["0.0.0"]);
  assert.equal(calls.length, 2);
  for (const status of [401, 403, 404]) {
    assert.throws(
      () =>
        authoritativePackageInventory({
          repository: REPOSITORY,
          token: "token",
          apiBase: "https://api.github.invalid",
          request: () => ({ status, body: "not found" }),
        }),
      /namespace visibility/u,
      `status ${String(status)}`,
    );
  }
});

void test("builds one exact scoped dry-run command per package in supplied order", () => {
  const packages = [...PUBLISHED_NAMES].toReversed().map((name) => ({
    name,
    version: "0.0.0",
    archive: `archives/${name.replaceAll("@", "").replaceAll("/", "-")}.tgz`,
    bytes: 1,
    sha256: DIGEST,
    integrity: INTEGRITY,
    state: "new",
  }));
  const plan = buildPublishPlan({
    sourceRevision: SOURCE_REVISION,
    registry: GITHUB_PACKAGES_REGISTRY,
    version: "0.0.0",
    packages,
    packageNames: PUBLISHED_NAMES,
    scope: "@acme",
    repository: REPOSITORY,
  });
  assert.equal(plan.packageCount, 11);
  assert.equal(plan.registry, GITHUB_PACKAGES_REGISTRY);
  assert.equal(plan.repository, REPOSITORY);
  assert.equal(plan.scope, "@acme");
  assert.deepEqual(
    plan.packages.map(({ name }) => name),
    [...PUBLISHED_NAMES],
  );
  for (const record of plan.packages) {
    assert.deepEqual(record.command, [
      "npm",
      "publish",
      record.archive,
      "--dry-run",
      `--registry=${GITHUB_PACKAGES_REGISTRY}`,
      "--access=restricted",
    ]);
  }
  assert.throws(
    () => buildPublishPlan({ ...plan, registry: "https://registry.invalid" }),
    /registry must be/u,
  );
});

void test("requires explicit dry-run, repository, and staging inputs", () => {
  assert.deepEqual(
    parseArguments([
      "--dry-run",
      "--closure=closure",
      "--staging=stage",
      `--repository=${REPOSITORY}`,
    ]),
    {
      help: false,
      dryRun: true,
      checkExisting: false,
      closure: "closure",
      staging: "stage",
      repository: REPOSITORY,
    },
  );
  assert.throws(
    () => parseArguments(["--dry-run", "--closure=closure", "--staging=stage"]),
    /requires --closure, --staging, and --repository/u,
  );
  assert.throws(
    () => parseArguments(["--closure=closure", "--staging=stage", `--repository=${REPOSITORY}`]),
    /requires --dry-run/u,
  );
});

void test("guards the workflow against untrusted events and live upload", () => {
  const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
  const start = workflow.indexOf("  github-packages-publish:");
  const end = workflow.indexOf("\n  cross-platform-runtime:", start);
  assert.ok(start > 0 && end > start);
  const job = workflow.slice(start, end);
  assert.match(
    job,
    /github\.event_name == 'workflow_dispatch'[\s\S]*inputs\.github_packages_dry_run == true[\s\S]*github\.event\.repository\.fork == false[\s\S]*github\.event\.repository\.default_branch/u,
  );
  assert.match(job, /packages: read/u);
  assert.match(job, /secrets\.SYTUI_GITHUB_PACKAGES_TOKEN/u);
  assert.match(job, /scope: "@\$\{\{ github\.repository_owner \}\}"/u);
  assert.match(job, /--repository="\$GITHUB_REPOSITORY"/u);
  assert.match(job, /--dry-run/u);
  assert.match(job, /--check-existing/u);
  assert.match(job, /--registry=https:\/\/npm\.pkg\.github\.com/u);
  assert.doesNotMatch(job, /actions\/upload-artifact/u);
  assert.doesNotMatch(job, /npm publish/u);
});
