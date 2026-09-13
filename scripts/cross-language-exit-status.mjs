export function crossLanguageExitCode({ probes, report, strict, injectedDivergence }) {
  const failed = probes.some((probe) => probe.status === "failed");
  const unavailable = probes.some((probe) => probe.status === "unavailable");
  const observedFailure = report.fixtures.some(
    (fixture) =>
      fixture.differences.length > 0 ||
      fixture.adapters.some(
        (adapter) => adapter.status === "failed" || adapter.status === "mismatch",
      ),
  );
  const incomplete = report.fixtures.some((fixture) => {
    if (fixture.status === "unsupported") return true;
    if ((fixture.unobservedRequiredFields?.length ?? 0) > 0) return true;
    return fixture.adapters.some(
      (adapter) =>
        adapter.status === "passed" &&
        fixture.requiredFields?.some((field) => adapter.hashes?.[field] === null),
    );
  });
  const onlyUnavailableFixtures =
    report.fixtures.length > 0 &&
    report.fixtures.every((fixture) => fixture.status === "unavailable");
  if (injectedDivergence !== undefined) {
    const detected = report.fixtures.some((fixture) =>
      fixture.differences.some((difference) => difference.adapterId === injectedDivergence),
    );
    return failed || unavailable || !detected ? 1 : 0;
  }
  return failed ||
    observedFailure ||
    incomplete ||
    (report.equal === false && !onlyUnavailableFixtures) ||
    (strict && unavailable)
    ? 1
    : 0;
}

export function captureRustCloseSnapshot(session) {
  const first = publicCallSucceeded(() => session.close());
  const second = publicCallSucceeded(() => session.dispose());
  let closed = false;
  const stateRead = publicCallSucceeded(() => {
    closed = session.isDisposed() === true;
  });
  return { idempotent: first && second, state: stateRead && closed ? "closed" : "active" };
}

function publicCallSucceeded(operation) {
  try {
    operation();
    return true;
  } catch {
    return false;
  }
}
