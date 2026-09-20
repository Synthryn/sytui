# GitHub Packages publish plan

SyTUI packages remain private in source. The guarded CI job creates an exact
11-package GitHub Packages plan from the verified aggregate closure; it does
not upload anything. Each staged package is scoped to the GitHub repository
owner (`@owner/name`), including the source `sytui` facade. GitHub owner and
repository identity comparisons are case-insensitive; only the npm scope is
lowercased.

## Run the plan

1. Add the `SYTUI_GITHUB_PACKAGES_TOKEN` repository secret. It needs read
   access to inspect existing package versions. Do not put a token in Git.
2. From the default branch, dispatch **CI** with the exact `source_sha`, plan
   artifact inputs, and `github_packages_dry_run: true`.
3. Review the emitted `publish-plan.json` records. Every package must have the
   same version, exact internal pins, the repository URL, and the registry must
   be `https://npm.pkg.github.com`. The account type is resolved through
   `/users/{owner}`. For a user owner, the authenticated `/user` login must
   match the repository owner case-insensitively; inventory and version checks
   then use `/user/packages` and `/user/packages/npm/{package}/versions`. For
   an organization, those checks use `/orgs/{owner}/packages` and
   `/orgs/{owner}/packages/npm/{package}/versions`. Package records must link
   to the exact repository, case-insensitively.
   An ambiguous or unauthorized response fails closed; a byte change for an
   existing version also fails closed.

The job runs only for an explicit manual dispatch on the default branch in the
upstream repository. It stages copies outside the checkout, rewrites package
names and internal dependency keys into the owner scope, adds repository
metadata, and removes only `private` from those copies. Source manifests remain
private and unchanged.

There is intentionally no upload step. A future publication change must add a
separate reviewed authorization and validation gate; do not replace the
`--dry-run` plan command in place.
