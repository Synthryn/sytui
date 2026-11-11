export function reportNativeTerminalFailure(
  onTerminalFailure: ((error: unknown) => void) | undefined,
  error: unknown,
  onNotificationError: (error: unknown) => void,
): void {
  if (onTerminalFailure === undefined) return;
  try {
    onTerminalFailure(error);
  } catch (notificationError: unknown) {
    onNotificationError(notificationError);
  }
}

export function reportNativeOrchestratorError(
  onError: ((error: unknown) => void | Promise<void>) | undefined,
  error: unknown,
  onReporterError: (error: unknown) => void,
): void {
  if (onError === undefined) return;
  try {
    const result = onError(error);
    if (result !== undefined) void result.catch(onReporterError);
  } catch (reporterError: unknown) {
    onReporterError(reporterError);
  }
}
