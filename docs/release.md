# Releasing

SyTUI, SyPi and the SyPi plugins share one version. SyTUI publishes first; SyPi then pins
`@synthryn/sytui` at exactly that version.

A SyTUI release is eight npm packages: `@synthryn/sytui`, six platform packages
`@synthryn/sytui-<platform>` and `@synthryn/sytui-showcase`, the `sytui-showcase` command. The
platform packages are published first and the showcase last, so none points at a version that is not
there yet.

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

Check that the letters beside pictures stay:

```sh
python3 scripts/qualification/kitty-letters.py
```

It draws text in cells beside progress bars that are pictures and fails when Kitty's own text of the
screen misses a letter.

On Linux with X11, check that the window of an input method stays at the caret (needs Pillow and a
display without a window manager):

```sh
xvfb-run python3 scripts/qualification/kitty-input-method.py
```

It plays the input method: Kitty tells it where the caret is while text is composed, committed and
typed and while the caret moves, and it fails when that place is not at the caret of the field.

Last, check even areas, page changes and tmux (needs tmux and Pillow):

```sh
python3 scripts/qualification/real-terminals.py          # --only seams|pages|tmux picks one
```

It fails on a line or gap inside an area of one colour, on text or pictures that differ between a page
opened directly and the same page returned to, and on a refused picture command or stray characters
in tmux. The nightly CI run does all these checks under a virtual display with the current Kitty; a
person starts it for Kitty 0.32.2 (`--kitty PATH`), which has no screenshot command and so leaves
the even areas unmeasured, and Windows Terminal needs a look by eye.

`python3 scripts/qualification/real-terminal-times.py` prints how long Kitty takes from a key to the
finished answer, with SyTUI and with a bare echo; `--open "open -na Ghostty --args -e"` measures
another terminal. It judges nothing: run it on a quiet machine and compare with the last release.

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
   Run `npx @synthryn/sytui-showcase@<version>` there too, open a page and quit with Ctrl+C.
   Do the same on a clean Windows machine in Windows Terminal.

A v* tag must be on `master`, or the release fails before building. After publishing, the release
workflow creates the GitHub release. Its notes are the version's section of `CHANGELOG.md`, or
git-cliff's from the commits when there is none. GitHub accepts 125,000 characters; longer notes stop
the release before anything is published.

A rerun of a failed release skips what is already published.

To rehearse a release without publishing, run the workflow by hand:
`gh workflow run release.yml --ref <branch>`. It builds all six native packages, stages and
verifies all eight packages and stops at `npm publish --dry-run`.

The nightly job publishes even without changes, because SyPi pins the version of the same date. It
starts twice, in case GitHub had no runner for it the first time, and does nothing when the showcase,
which is published last, is already on npm at that version.

After a dependency change, regenerate the inventory with
`node packages/sytui/scripts/native-provenance.mjs --write`.

`pnpm run release:dry-run` packs the current platform's package set and the showcase, installs them
into an empty project, draws a frame and the showcase's pages and starts its command. Nothing is
published. The native build has strict
[requirements](../CONTRIBUTING.md#the-native-build-is-strict), and release builds also refuse
uncommitted build inputs.
