import { Dialog } from "../dialog.ts";
import { Drawer, Sheet } from "../drawer.ts";
import { ResponsiveShell } from "../responsive-shell.ts";
import { registerCatalogueComponents } from "./registry-support.ts";

/**
 * Register implementations referenced by catalogue definitions without
 * importing the complete root entrypoint.
 */
registerCatalogueComponents({ Dialog, Drawer, ResponsiveShell, Sheet });
