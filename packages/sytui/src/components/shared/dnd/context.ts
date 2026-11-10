import { createContext } from "react";
import type { CollectionDnd } from "./collection-dnd.ts";

/** The collection whose drop indicator is being rendered. */
export const CollectionDndContext = createContext<CollectionDnd | null>(null);
