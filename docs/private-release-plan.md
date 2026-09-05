# Private release plan authorization

The strict publish dry-run consumes `PLAN.md` only in the manual CI release
job. Push and pull-request jobs do not download the private plan.

## Provision the verifier

The release signing custodian creates an Ed25519 key outside the repository
and keeps the private key outside GitHub. Commit only the SPKI PEM public key
as `release-plan-public-key.pem` through the normal reviewed source path:

```sh
openssl genpkey -algorithm Ed25519 -out /secure/path/release-plan-private-key.pem
openssl pkey -in /secure/path/release-plan-private-key.pem \
  -pubout -out release-plan-public-key.pem
```

The checked-in file is initially a fail-closed placeholder. Manual release
validation cannot succeed until the real public key is reviewed and committed.

## Sign and upload a plan

Choose the exact commit on the default branch, calculate the plan digest, and
create the canonical authorization payload without printing the plan:

```sh
SOURCE_SHA="$(git rev-parse HEAD)"
PLAN_SHA256="$(shasum -a 256 PLAN.md | awk '{print $1}')"
PAYLOAD="$(mktemp)"
trap 'rm -f "$PAYLOAD"' EXIT
printf 'sytui-private-release-plan-v1\nsource-sha:%s\nplan-sha256:%s\n' \
  "$SOURCE_SHA" "$PLAN_SHA256" >"$PAYLOAD"
openssl pkeyutl -sign -rawin -inkey /secure/path/release-plan-private-key.pem \
  -in "$PAYLOAD" -out PLAN.md.sig
test "$(wc -c <PLAN.md.sig | tr -d ' ')" = 64
```

Upload one immutable GitHub Actions v4-or-newer artifact whose root contains
exactly `PLAN.md` and the raw 64-byte `PLAN.md.sig`. Record the uploading
workflow run ID and returned artifact ID.

Dispatch `CI` from the repository default branch with `source_sha`,
`plan_sha256`, `plan_run_id`, and `plan_artifact_id`. CI checks the selected
ref and clean checkout, downloads that exact artifact, verifies the plan digest
and Ed25519 authorization, materializes `PLAN.md` with mode `0600`, runs the
strict publish dry-run, and removes both the plan and downloaded artifact.
