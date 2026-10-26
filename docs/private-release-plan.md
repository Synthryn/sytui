# Private release plan authorization

The strict publish dry-run is reserved for the protected manual Forgejo release
job on master. Push and pull-request jobs do not download the private plan.
Authenticated Forgejo plan retrieval is not integrated, so the live job exits
before plan materialization or publication. The verifier key remains a separate
fail-closed hold; source validation does not authorize signing, dispatch or release.

## Provision the verifier

The release signing custodian creates an Ed25519 key outside the repository
and keeps the private key outside the repository and CI artifacts. Commit only the SPKI PEM public key
as `release-plan-public-key.pem` through the normal reviewed source path:

```sh
openssl genpkey -algorithm Ed25519 -out /secure/path/release-plan-private-key.pem
openssl pkey -in /secure/path/release-plan-private-key.pem \
  -pubout -out release-plan-public-key.pem
```

The checked-in file is initially a fail-closed placeholder. Manual release
validation cannot succeed until the real public key is reviewed and committed.

## Sign and upload a plan

After separate release authorization, choose the exact master commit, calculate the plan digest, and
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

The future authenticated Forgejo retrieval path must bind one immutable artifact
whose root contains exactly `PLAN.md` and the raw 64-byte `PLAN.md.sig`, together
with its workflow run and artifact IDs. Do not substitute the disabled GitHub
workflow or a mutable URL for that missing integration.

Once retrieval and key provisioning are separately approved and implemented,
the protected manual job must bind `source_sha`, `plan_sha256`, `plan_run_id`,
and `plan_artifact_id` to the selected master ref and clean checkout. It must
verify the digest and Ed25519 authorization before creating `PLAN.md` with mode
`0600`, and remove the private plan after the strict dry-run. Those are required
release conditions, not claims that the current held job completes them.
