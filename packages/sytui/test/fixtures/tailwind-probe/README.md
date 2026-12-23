# Tailwind probe fixtures

`inventory.ts` lists Tailwind classes. The probe tests render each one against a control class on the
cell route (`baseline.json`) and on the Kitty route (`baseline-kitty.json`) and record a verdict:
`works`, `partial`, `no effect` or `rejected`. Every row is a test of its own. On the
cell route it must keep the verdict its baseline records; on the Kitty route, which runs on wall
time, a row recorded as `works` must keep working.
`recipes.ts` holds the scene that makes each row observable, and `kitty-terminal.mjs` stands in for a
Kitty terminal.

From `packages/sytui`, with a built native addon:

```sh
pnpm exec vitest run test/tailwind-probe-matrix.test.tsx test/tailwind-probe-kitty.test.tsx
```

To update the baselines, run the same command with `SYTUI_TEST_PROBE_UPDATE_BASELINE=1`, review the
diff, then regenerate `docs/tailwind-support.md` from the repository root:

```sh
pnpm exec tsx scripts/build/generate-tailwind-support.mjs
```

Each run writes a full report to `.cache/tailwind-probe-matrix*.json` in the repository root.
