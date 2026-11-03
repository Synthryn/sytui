import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import test from "node:test";
import { CANONICAL_RELEASE_PACKAGE_NAMES } from "./release-package-contract.mjs";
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
const REPOSITORY = "Synthryn/sytui";
const PUBLISHED_NAMES = publishedPackageNames("Synthryn");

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
    GITHUB_PACKAGE_NAMES.map((name) => `@synthryn/${name.replace(/^@sytui\//u, "")}`),
  );
  assert.deepEqual(parseRepository(REPOSITORY), {
    owner: "Synthryn",
    name: "sytui",
    value: REPOSITORY,
  });
  assert.deepEqual(
    assertRepositoryIdentity(REPOSITORY, "sYnThRyN/SYTUI"),
    parseRepository(REPOSITORY),
  );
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
    publishedName: "@synthryn/extension-host",
    owner: "Synthryn",
    repository: parseRepository(REPOSITORY),
    version: "0.0.0",
  });
  assert.equal(source.name, "@sytui/extension-host");
  assert.equal(source.private, true);
  assert.equal(transformed.name, "@synthryn/extension-host");
  assert.equal(transformed.private, undefined);
  assert.deepEqual(transformed.repository, {
    type: "git",
    url: "https://github.com/Synthryn/sytui.git",
  });
  assert.equal(transformed.dependencies["@synthryn/core"], "0.0.0");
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
        name: "@synthryn/sytui",
        version: "0.0.0",
        integrity: INTEGRITY,
        existing: {
          name: "@synthryn/sytui",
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
        name: "@synthryn/sytui",
        version: "0.0.0",
        integrity: INTEGRITY,
        existing: {
          name: "@synthryn/sytui",
          version: "0.0.0",
          dist: { integrity: "sha512-different" },
        },
      }),
    /bytes differ/u,
  );
  assert.equal(
    assertExistingPackage({
      name: "@synthryn/sytui",
      version: "0.0.0",
      integrity: INTEGRITY,
      existing: { name: "@synthryn/sytui", version: "0.0.0", dist: { integrity: INTEGRITY } },
    }),
    "existing",
  );
  assert.equal(
    assertExistingPackage({ name: "@synthryn/sytui", version: "0.0.0", integrity: INTEGRITY }),
    "new",
  );
});

void test("requires independently authenticated authoritative namespace inventory", () => {
  const calls = [];
  const request = ({ url }) => {
    calls.push(url);
    if (url.endsWith("/users/Synthryn")) {
      return { status: 200, body: JSON.stringify({ type: "User" }) };
    }
    if (url.endsWith("/user")) {
      return { status: 200, body: JSON.stringify({ login: "sYnThRyN" }) };
    }
    if (url.includes("/versions?")) {
      return { status: 200, body: JSON.stringify([{ name: "0.0.0" }]) };
    }
    return {
      status: 200,
      body: JSON.stringify([{ name: "@synthryn/sytui", repository: { full_name: REPOSITORY } }]),
    };
  };
  const inventory = authoritativePackageInventory({
    repository: REPOSITORY,
    token: "token",
    apiBase: "https://api.github.invalid",
    request,
  });
  assert.equal(inventory.has("@synthryn/sytui"), true);
  const versions = authoritativePackageVersions({
    repository: REPOSITORY,
    packageName: "@synthryn/sytui",
    token: "token",
    apiBase: "https://api.github.invalid",
    request,
  });
  assert.deepEqual([...versions], ["0.0.0"]);
  assert.deepEqual(calls, [
    "https://api.github.invalid/users/Synthryn",
    "https://api.github.invalid/user",
    "https://api.github.invalid/user/packages?package_type=npm&per_page=100&page=1",
    "https://api.github.invalid/users/Synthryn",
    "https://api.github.invalid/user",
    "https://api.github.invalid/user/packages/npm/%40synthryn%2Fsytui/versions?per_page=100&page=1",
  ]);
  const orgCalls = [];
  authoritativePackageInventory({
    repository: "Synthryn/sytui-org",
    token: "token",
    apiBase: "https://api.github.invalid",
    request: ({ url }) => {
      orgCalls.push(url);
      return url.endsWith("/users/Synthryn")
        ? { status: 200, body: JSON.stringify({ type: "Organization" }) }
        : { status: 200, body: "[]" };
    },
  });
  assert.match(orgCalls[1], /\/orgs\/Synthryn\/packages\?/u);
  authoritativePackageVersions({
    repository: "Synthryn/sytui-org",
    packageName: "@synthryn/sytui",
    token: "token",
    apiBase: "https://api.github.invalid",
    request: ({ url }) => {
      orgCalls.push(url);
      return url.endsWith("/users/Synthryn")
        ? { status: 200, body: JSON.stringify({ type: "Organization" }) }
        : { status: 200, body: "[]" };
    },
  });
  assert.match(orgCalls[3], /\/orgs\/Synthryn\/packages\/npm\/%40synthryn%2Fsytui\/versions\?/u);
  assert.throws(
    () =>
      authoritativePackageInventory({
        repository: REPOSITORY,
        token: "token",
        apiBase: "https://api.github.invalid",
        request: ({ url }) =>
          url.endsWith("/users/Synthryn")
            ? { status: 200, body: JSON.stringify({ type: "User" }) }
            : url.endsWith("/user")
              ? { status: 200, body: JSON.stringify({ login: "other" }) }
              : { status: 200, body: "[]" },
      }),
    /authenticated owner mismatch/u,
  );
  assert.throws(
    () =>
      authoritativePackageInventory({
        repository: REPOSITORY,
        token: "token",
        expectedPackageNames: ["@synthryn/sytui"],
        apiBase: "https://api.github.invalid",
        request: ({ url }) =>
          url.endsWith("/users/Synthryn")
            ? { status: 200, body: JSON.stringify({ type: "User" }) }
            : url.endsWith("/user")
              ? { status: 200, body: JSON.stringify({ login: "Synthryn" }) }
              : {
                  status: 200,
                  body: JSON.stringify([
                    { name: "@synthryn/sytui", repository: { full_name: "Other/repo" } },
                  ]),
                },
      }),
    /repository association mismatch/u,
  );
  for (const status of [401, 403, 404]) {
    assert.throws(
      () =>
        authoritativePackageInventory({
          repository: REPOSITORY,
          token: "token",
          apiBase: "https://api.github.invalid",
          request: () => ({ status, body: "not found" }),
        }),
      /visibility/u,
      `status ${String(status)}`,
    );
  }
  for (const status of [401, 403, 404]) {
    assert.throws(
      () =>
        authoritativePackageInventory({
          repository: REPOSITORY,
          token: "token",
          apiBase: "https://api.github.invalid",
          request: ({ url }) =>
            url.endsWith("/users/Synthryn")
              ? { status: 200, body: JSON.stringify({ type: "User" }) }
              : { status, body: "not found" },
        }),
      /visibility/u,
      `authenticated status ${String(status)}`,
    );
  }
});

void test(
  "keeps GitHub API bearer credentials out of curl argv",
  { skip: process.platform === "win32" },
  () => {
    const fixture = mkdtempSync(join(tmpdir(), "sytui-github-api-credential-"));
    const bin = join(fixture, "bin");
    const capture = join(fixture, "curl-calls.jsonl");
    const curl = join(bin, "curl");
    const token = "dummy-github-api-token";
    const originalPath = process.env.PATH;
    const originalCapture = process.env.SYTUI_TEST_CURL_CAPTURE;
    const originalFailure = process.env.SYTUI_TEST_CURL_FAILURE;
    mkdirSync(bin);
    writeFileSync(
      curl,
      `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
let input = "";
for await (const chunk of process.stdin) input += chunk;
appendFileSync(
  process.env.SYTUI_TEST_CURL_CAPTURE,
  JSON.stringify({ args: process.argv.slice(2), input }) + "\\n",
);
if (process.env.SYTUI_TEST_CURL_FAILURE === "1") {
  await new Promise((resolve) => {
    process.stdout.write("child stdout: " + input, () => {
      process.stderr.write("child stderr: " + input, resolve);
    });
  });
  process.exit(2);
}
const url = process.argv.at(-1);
let body;
if (url.endsWith("/users/Synthryn")) {
  body = JSON.stringify({ type: "User" });
} else if (url.endsWith("/user")) {
  body = JSON.stringify({ login: "Synthryn" });
} else if (url.includes("/packages?")) {
  body = JSON.stringify([{ name: "@synthryn/sytui", repository: { full_name: "Synthryn/sytui" } }]);
} else if (url.includes("/versions?")) {
  body = JSON.stringify([{ name: "0.0.0", repository: { full_name: "Synthryn/sytui" } }]);
} else {
  body = "[]";
}
process.stdout.write(body + "\\n200");
`,
    );
    chmodSync(curl, 0o755);

    try {
      process.env.PATH = `${bin}${delimiter}${originalPath ?? ""}`;
      process.env.SYTUI_TEST_CURL_CAPTURE = capture;
      delete process.env.SYTUI_TEST_CURL_FAILURE;

      assert.throws(
        () =>
          authoritativePackageInventory({
            repository: REPOSITORY,
            token: `${token}\r\nX-Injected: true`,
            apiBase: "https://api.github.invalid",
          }),
        /line break/u,
      );
      assert.equal(existsSync(capture), false);

      const inventory = authoritativePackageInventory({
        repository: REPOSITORY,
        token,
        apiBase: "https://api.github.invalid",
      });
      assert.equal(inventory.has("@synthryn/sytui"), true);
      assert.deepEqual(
        [
          ...authoritativePackageVersions({
            repository: REPOSITORY,
            packageName: "@synthryn/sytui",
            token,
            apiBase: "https://api.github.invalid",
          }),
        ],
        ["0.0.0"],
      );

      const calls = readFileSync(capture, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.equal(calls.length, 6);
      assert.deepEqual(
        calls.map((call) => call.args.at(-1)),
        [
          "https://api.github.invalid/users/Synthryn",
          "https://api.github.invalid/user",
          "https://api.github.invalid/user/packages?package_type=npm&per_page=100&page=1",
          "https://api.github.invalid/users/Synthryn",
          "https://api.github.invalid/user",
          "https://api.github.invalid/user/packages/npm/%40synthryn%2Fsytui/versions?per_page=100&page=1",
        ],
      );
      for (const call of calls) {
        assert.deepEqual(call.args, [
          "--silent",
          "--show-error",
          "--location",
          "--max-time",
          "30",
          "--header",
          "@-",
          "--header",
          "Accept: application/vnd.github+json",
          "--write-out",
          "\n%{http_code}",
          call.args.at(-1),
        ]);
        assert.equal(JSON.stringify(call.args).includes(token), false);
        assert.equal(call.input, `Authorization: Bearer ${token}\n`);
      }

      process.env.SYTUI_TEST_CURL_FAILURE = "1";
      assert.throws(
        () =>
          authoritativePackageInventory({
            repository: REPOSITORY,
            token,
            apiBase: "https://api.github.invalid",
          }),
        (error) => {
          assert.equal(error.message.includes(token), false);
          assert.doesNotMatch(error.message, /child stdout|child stderr|Authorization:/u);
          assert.match(error.message, /GitHub Packages API request failed/u);
          assert.match(error.message, /exit status 2/u);
          assert.match(error.message, /https:\/\/api\.github\.invalid\/users\/Synthryn/u);
          return true;
        },
      );
      const failedCall = JSON.parse(readFileSync(capture, "utf8").trim().split("\n").at(-1));
      assert.equal(JSON.stringify(failedCall.args).includes(token), false);
      assert.equal(failedCall.input, `Authorization: Bearer ${token}\n`);
    } finally {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
      if (originalCapture === undefined) delete process.env.SYTUI_TEST_CURL_CAPTURE;
      else process.env.SYTUI_TEST_CURL_CAPTURE = originalCapture;
      if (originalFailure === undefined) delete process.env.SYTUI_TEST_CURL_FAILURE;
      else process.env.SYTUI_TEST_CURL_FAILURE = originalFailure;
      rmSync(fixture, { force: true, recursive: true });
    }
  },
);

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
    scope: "@synthryn",
    repository: REPOSITORY,
  });
  assert.equal(plan.packageCount, CANONICAL_RELEASE_PACKAGE_NAMES.length);
  assert.ok(PUBLISHED_NAMES.includes("@synthryn/react"));
  assert.equal(plan.registry, GITHUB_PACKAGES_REGISTRY);
  assert.equal(plan.repository, REPOSITORY);
  assert.equal(plan.scope, "@synthryn");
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
  assert.match(job, /owner="\$\{GITHUB_REPOSITORY_OWNER,,\}"/u);
  assert.match(job, /npm config set "@\$\{owner\}:registry"/u);
  assert.match(job, /--repository="\$GITHUB_REPOSITORY"/u);
  assert.match(job, /--dry-run/u);
  assert.match(job, /--check-existing/u);
  assert.match(job, /--registry=https:\/\/npm\.pkg\.github\.com/u);
  assert.doesNotMatch(job, /actions\/upload-artifact/u);
  assert.doesNotMatch(job, /npm publish/u);
});

export const githubPackagesPublishTestsRegistered = true;
