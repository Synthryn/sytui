/**
 * Return the semantic text that remains available when a custom visual surface
 * cannot be rendered.
 */
export function customSurfaceFallbackText(protocol: string, alt: string): string {
  return alt.length > 0 ? alt : `${protocol} unavailable`;
}
