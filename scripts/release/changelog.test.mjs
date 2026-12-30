import assert from "node:assert/strict";
import test from "node:test";
import { RELEASE_BODY_LIMIT, releaseNotes, releaseWritten } from "./changelog.mjs";

const HEAD = "# Changelog\n\n";
const generate = () => "- generated";

void test("written Unreleased notes become the version section, once and unchanged", () => {
  const notes = "\n\n### Added\n\n- a thing\n\n## [0.1.0] - 2026-01-01\n";
  assert.equal(
    releaseWritten(`${HEAD}## Unreleased${notes}`, "0.2.0", "2026-02-03"),
    `${HEAD}## [0.2.0] - 2026-02-03${notes}`,
  );
});

void test("without written notes the section is left to git-cliff", () => {
  assert.equal(releaseWritten(`${HEAD}## [0.1.0] - 2026-01-01\n- a`, "0.2.0", "d"), null);
  assert.equal(releaseWritten(`${HEAD}## Unreleased\n\n## [0.1.0]\n- a`, "0.2.0", "d"), null);
});

void test("the release notes are the version's written section, else git-cliff's", () => {
  const changelog = `${HEAD}## [0.2.0-alpha.1](url) - d\n\n- written\n\n## [0.2.0] - d\n\n- other\n`;
  assert.equal(releaseNotes(changelog, "0.2.0-alpha.1", generate), "- written");
  assert.equal(releaseNotes(changelog, "0.2.0", generate), "- other");
  assert.equal(releaseNotes(changelog, "0.3.0", generate), "- generated");
});

void test("notes longer than GitHub's release body are refused", () => {
  const changelog = `${HEAD}## [0.2.0]\n\n${"a".repeat(RELEASE_BODY_LIMIT + 1)}\n`;
  assert.throws(() => releaseNotes(changelog, "0.2.0", () => ""), /125001 characters/u);
});
