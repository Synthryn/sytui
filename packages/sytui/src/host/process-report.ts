let made: { readonly value: unknown } | undefined;

/** Node's diagnostic report, made once: it costs ~10 ms. */
export function processReport(): unknown {
  made ??= { value: process.report?.getReport() };
  return made.value;
}
