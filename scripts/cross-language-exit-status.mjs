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
  if (injectedDivergence !== undefined) {
    const detected = report.fixtures.some((fixture) =>
      fixture.differences.some((difference) => difference.adapterId === injectedDivergence),
    );
    return failed || unavailable || !detected ? 1 : 0;
  }
  return failed || observedFailure || (strict && unavailable) ? 1 : 0;
}
