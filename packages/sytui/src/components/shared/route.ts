import { createContext, useContext } from "react";
import { useKittyRoute } from "../../react/root-context.ts";

export const PixelRouteContext = createContext<boolean | null>(null);

/** True on the Kitty (pixel) route, where a control may draw sub-cell shapes. */
export function usePixelRoute(): boolean {
  const forced = useContext(PixelRouteContext);
  const kitty = useKittyRoute();
  return forced ?? kitty;
}
