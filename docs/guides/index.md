# Build

Use the guide that matches the task in front of you:

- **Make a screen:** start with `sytui` and `sytui/ui`, then keep state and
  actions in ordinary TypeScript.
- **Give it a visual system:** use the bounded `className` utilities and
  semantic theme tokens documented in `packages/sytui/docs/api.md` in the
  checkout. This is terminal styling, not browser CSS.
- **Handle narrow terminals:** prefer semantic layout and responsive catalogue
  components; the renderer still measures in terminal cells.
- **Add rich content:** treat media and other rich surfaces as capability-
  gated additions; use a documented text fallback where the contract provides
  one.
- **Test behavior:** use deterministic headless tests for component and user
  interaction behavior, then add a real PTY check when terminal lifecycle or
  physical output is the risk.

The package-owned `packages/sytui/docs/quickstart.md`, `product-guide.md`, and
`api.md` remain the detailed guides in this private checkout. This index keeps
the site entry point task-first without copying those long references.
