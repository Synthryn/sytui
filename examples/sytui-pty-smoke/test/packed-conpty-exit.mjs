export function isSuccessfulConptyExit(exitCode, signal) {
  return exitCode === 0 && (signal === undefined || signal === 0);
}
