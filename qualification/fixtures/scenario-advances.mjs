// Number of state changes each scenario of scenario-app.mjs makes. The harness
// sends one SIGUSR2 per change; the app refuses to start if the counts differ.
export const SCENARIO_ADVANCES = Object.freeze({
  scroll: 6,
  stream: 40,
  modal: 2,
  busy: 2,
  replace: 1,
  crash: 1,
  "opacity-subtree": 5,
});
