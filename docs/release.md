# Releasing

SyTUI, SyPi and the SyPi plugins share one version. SyTUI publishes first; SyPi then pins
`@synthryn/sytui` at exactly that version.

| Channel | Branch    | Version                       | npm tag  | Workflow                        |
| ------- | --------- | ----------------------------- | -------- | ------------------------------- |
| prod    | `master`  | `0.1.0-alpha.N`, tag `vX.Y.Z` | `latest` | `.github/workflows/release.yml` |
| nightly | `staging` | `version.mjs next`, no tag    | `next`   | `.github/workflows/nightly.yml` |

Changes move `dev` → `staging` → `master` through pull requests. Once a pull request's
`green gate` check passes, an admin fast-forwards the target branch to it
(`git push origin dev:staging`), and GitHub marks the pull request merged. The branches keep the same
commits; the merge buttons are not used, because rebase and squash create new commits. `dev` publishes nothing.

The publish jobs run npm 11.21.3, which publishes through a trusted publisher entry on npmjs.com (one
per package and workflow) and needs no token then. Where a package has no entry, npm uses the
repository secret `NPM_TOKEN`. Both workflows audit the JavaScript lockfiles before publishing.

The source manifests stay `private`, so nothing can be published from the tree.
`scripts/release/npm-stage.mjs` removes that in a throwaway copy and adds the platform packages as
exact-version `optionalDependencies`.

## Real terminals

Unit tests answer like recorded terminals, but none of them draws. Before a release, run the pixel
route in a real Kitty on a machine with a display (after `pnpm run build`):

```sh
python3 scripts/qualification/kitty-images.py            # --kitty PATH picks another build
```

It drives chat, a sheet and font zoom in a hidden window and fails if Kitty refuses a picture
command or the app ends without pictures. Run it on the current Kitty and on 0.32.2, which frees
pictures differently.

Then check that labels sit in the middle of their controls as Kitty draws them (needs Pillow):

```sh
python3 scripts/qualification/kitty-centring.py          # --out DIR keeps the screenshots
```

It measures the ink of each label in Kitty's own screenshot and fails when one is more than 1.5 px
off the middle, when controls of one size differ in height, or when a fill has a hole.

Three more checks look at a page as a whole, at the caret and at the time a key press takes:

```sh
python3 scripts/qualification/kitty-pages.py             # needs Pillow and tmux
python3 scripts/qualification/kitty-input-method.py      # Linux with X11; needs xdotool, dbus and gi
python3 scripts/qualification/kitty-latency.py           # X11; needs the Python package Xlib
```

The first fails when a page looks different after a switch or inside tmux, or shows a seam between
boxes that touch. The second fails when Kitty tells an input method another place than the caret's.
The third fails when SyTUI adds more than 33 ms to what a bare program needs in the same window.

The nightly CI run does all five under a virtual display.

For a terminal nobody has recorded, ask a user to run
`python3 scripts/termprobe.py --label NAME --out replies.json` in it and send the file.

## Cut a release

1. `node scripts/version.mjs set <version>`. It also updates both `Cargo.lock` files, the dependency inventory
   and `THIRD-PARTY-NOTICES`.
2. `pnpm run changelog`. It turns the written "Unreleased" section into the version section; with
   none written, git-cliff writes it from the commits since the last `v*` tag.
3. Commit to `dev`. Open a pull request from `dev` to `staging`, then one from `staging` to
   `master`, and tag the `master` commit `v<version>`.
   Tag only a commit whose `green gate` ran the heavy tier and passed.
4. After publishing, install the release by name on a clean Linux machine and a clean Mac
   (`npm install @synthryn/sytui react`) and run the README example: it must start and quit cleanly.
   Do the same on a clean Windows machine in Windows Terminal.

A v* tag must be on `master`, or the release fails before building. After publishing, the release
workflow creates the GitHub release. Its notes are the version's section of `CHANGELOG.md`, or
git-cliff's from the commits when there is none. GitHub accepts 125,000 characters; longer notes stop
the release before anything is published.

A rerun of a failed release skips what is already published.

To rehearse a release without publishing, run the workflow by hand:
`gh workflow run release.yml --ref <branch>`. It builds all six native packages, stages and
verifies them and stops at `npm publish --dry-run`.

The nightly job publishes even without changes, because SyPi pins the version of the same date. It
starts twice, in case GitHub had no runner for it the first time, and does nothing when that version
is already on npm.

After a dependency change, regenerate the inventory with
`node packages/sytui/scripts/native-provenance.mjs --write`.

`pnpm run release:dry-run` packs the current platform's package set, installs it into an empty
project and draws a frame. Nothing is published. The native build has strict
[requirements](../CONTRIBUTING.md#the-native-build-is-strict), and release builds also refuse
uncommitted build inputs.
