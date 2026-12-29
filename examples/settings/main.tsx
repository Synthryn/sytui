// `npx sytui dev examples/settings/main.tsx`
import { run } from "@synthryn/sytui";
import { SettingsForm } from "./app.tsx";

await run(<SettingsForm onSave={() => undefined} />).waitUntilExit();
