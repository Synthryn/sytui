#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  PROPERTY_ORDER_PATH,
  RUNTIME_ORDER_PATH,
  renderRuntime,
  validate,
} from "./generate-tailwind-property-order.mjs";

const root = resolve(new URL("../..", import.meta.url).pathname);
const artifact = JSON.parse(readFileSync(resolve(root, PROPERTY_ORDER_PATH), "utf8"));
const result = validate(artifact);
if (readFileSync(resolve(root, RUNTIME_ORDER_PATH), "utf8") !== renderRuntime(artifact)) {
  throw new Error("tailwind property order: runtime artifact is stale");
}
console.log(
  `tailwind property order: ${result.registrations} registrations, ${result.uniqueRoots} unique roots, ${result.duplicateRoots} duplicate roots, ${result.unsupported} unsupported`,
);
