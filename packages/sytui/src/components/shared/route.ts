import { createContext, useContext } from "react";
import { useKittyRoute } from "../../react/root-context.ts";

/** Forces the route a component draws for; `null` follows the running application's. */
export const PixelRouteContext = createContext<boolean | null>(null);

/**
 * True on the Kitty (pixel) route, where a control may draw sub-cell shapes (a thin rounded rail,
 * a round thumb, a gap of a few pixels). The cell route keeps its whole-cell glyph cues.
 */
export function usePixelRoute(): boolean {
  const forced = useContext(PixelRouteContext);
  const kitty = useKittyRoute();
  return forced ?? kitty;
}
