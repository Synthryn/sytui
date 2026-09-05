import type { UIKey } from "./types.ts";

/** Derive a scene action identity from a retained node and component-local key. */
export function actionIdForKey(nodeId: UIKey, actionKey: UIKey): string {
  const source = `action-key:${boundedKey(nodeId)}:${boundedKey(actionKey)}`;
  let hash = 14_695_981_039_346_656_037n;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= BigInt(source.charCodeAt(index));
    hash = (hash * 1_099_511_628_211n) & 18_446_744_073_709_551_615n;
  }
  return String(hash === 0n || hash === 1n ? 2n : hash);
}

function boundedKey(value: UIKey): string {
  const key = String(value);
  if (key.length === 0 || key.length > 128) throw new TypeError("action key must be bounded");
  return key;
}
