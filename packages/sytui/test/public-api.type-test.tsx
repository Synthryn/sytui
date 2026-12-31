// What an app author reaches for by name, and the word the types give for the web's `onClick`.
import {
  Button,
  Link,
  Switch,
  type DirectKeyEvent,
  type Key,
  type Selection,
} from "../src/index.ts";

export const picked = (keys: Selection, key: Key): boolean => keys === "all" || keys.has(key);
export const pressed = (event: DirectKeyEvent): string => event.key;

export const press = [
  <Button key="button" onPress={() => undefined} />,
  // @ts-expect-error a press is `onPress`
  <Button key="button-click" onClick={() => undefined} />,
  // @ts-expect-error a press is `onPress`
  <Link key="link" onClick={() => undefined} />,
  // @ts-expect-error a press is `onPress`
  <Switch key="switch" onClick={() => undefined} />,
];
