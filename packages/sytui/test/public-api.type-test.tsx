// What an app author reaches for by name.
import { Button, type DirectKeyEvent, type Key, type Selection } from "../src/index.ts";

export const picked = (keys: Selection, key: Key): boolean => keys === "all" || keys.has(key);
export const pressed = (event: DirectKeyEvent): string => event.key;

export const press = [<Button key="button" onPress={() => undefined} />];
