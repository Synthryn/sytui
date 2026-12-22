export function customSurfaceFallbackText(protocol: string, alt: string): string {
  return alt.length > 0 ? alt : `${protocol} unavailable`;
}
