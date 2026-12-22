#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  PROPERTY_ORDER_PATH,
  NATIVE_ORDER_PATH,
  renderNativeOrder,
  validate,
} from "./generate-tailwind-property-order.mjs";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const artifact = JSON.parse(readFileSync(resolve(root, PROPERTY_ORDER_PATH), "utf8"));
const result = validate(artifact);
if (readFileSync(resolve(root, NATIVE_ORDER_PATH), "utf8") !== renderNativeOrder(artifact)) {
  throw new Error("tailwind property order: native artifact is stale");
}
console.log(
  `tailwind property order: ${result.registrations} registrations, ${result.uniqueRoots} unique roots, ${result.duplicateRoots} duplicate roots`,
);
