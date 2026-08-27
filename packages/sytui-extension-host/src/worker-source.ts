export const COMPONENT_WORKER_SOURCE = String.raw`
import { parentPort, workerData } from "node:worker_threads";
import { createContext, Script, SourceTextModule } from "node:vm";

const FRAME_CHUNK_LENGTH = 256;
const MAX_FRAME_DEPTH = 256;
const textEncoder = new TextEncoder();

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function boundedJsonFrame(value, limit) {
  if (!Number.isSafeInteger(limit) || limit < 2) return null;
  const parts = [];
  const active = new Set();
  let bytes = 0;

  const append = (part) => {
    const partBytes = textEncoder.encode(part).byteLength;
    if (partBytes > limit - bytes) return false;
    bytes += partBytes;
    parts.push(part);
    return true;
  };

  const appendString = (value) => {
    if (!append("\"")) return false;
    let chunk = "";
    const flush = () => {
      if (chunk.length === 0) return true;
      const result = append(chunk);
      chunk = "";
      return result;
    };
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      let escaped = null;
      if (code === 0x22) escaped = "\\\"";
      else if (code === 0x5c) escaped = "\\\\";
      else if (code === 0x08) escaped = "\\b";
      else if (code === 0x0c) escaped = "\\f";
      else if (code === 0x0a) escaped = "\\n";
      else if (code === 0x0d) escaped = "\\r";
      else if (code === 0x09) escaped = "\\t";
      else if (code < 0x20) escaped = "\\u" + code.toString(16).padStart(4, "0");
      else if (code >= 0xd800 && code <= 0xdfff) {
        const next = value.charCodeAt(index + 1);
        if (code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
          chunk += value.charAt(index) + value.charAt(index + 1);
          index += 1;
        } else {
          escaped = "\\u" + code.toString(16).padStart(4, "0");
        }
      } else {
        chunk += value.charAt(index);
      }
      if (escaped !== null) {
        if (!flush() || !append(escaped)) return false;
      } else if (chunk.length >= FRAME_CHUNK_LENGTH && !flush()) {
        return false;
      }
    }
    return flush() && append("\"");
  };

  const write = (current, depth) => {
    if (depth > MAX_FRAME_DEPTH) return false;
    if (current === null) return append("null");
    if (typeof current === "boolean") return append(current ? "true" : "false");
    if (typeof current === "number") {
      return Number.isFinite(current) && append(Object.is(current, -0) ? "0" : String(current));
    }
    if (typeof current === "string") return appendString(current);
    if (typeof current !== "object") return false;
    if (active.has(current)) return false;
    active.add(current);
    try {
      if (Array.isArray(current)) {
        if (!append("[")) return false;
        for (let index = 0; index < current.length; index += 1) {
          if (index > 0 && !append(",")) return false;
          const descriptor = Object.getOwnPropertyDescriptor(current, String(index));
          if (descriptor === undefined || !Object.hasOwn(descriptor, "value") || !write(descriptor.value, depth + 1)) {
            return false;
          }
        }
        return append("]");
      }
      if (!append("{")) return false;
      const keys = Object.keys(current);
      for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index];
        if (key === undefined) return false;
        if (index > 0 && !append(",")) return false;
        const descriptor = Object.getOwnPropertyDescriptor(current, key);
        if (
          descriptor === undefined ||
          !Object.hasOwn(descriptor, "value") ||
          !appendString(key) ||
          !append(":") ||
          !write(descriptor.value, depth + 1)
        ) {
          return false;
        }
      }
      return append("}");
    } finally {
      active.delete(current);
    }
  };

  try {
    return write(value, 0) ? parts.join("") : null;
  } catch {
    return null;
  }
}

const config = workerData;
if (
  !isRecord(config) ||
  typeof config.artifactBytes !== "string" ||
  !Array.isArray(config.allowedImports) ||
  !config.allowedImports.every((value) => typeof value === "string") ||
  !Number.isSafeInteger(config.messageBytes) ||
  !Number.isSafeInteger(config.outputBytes)
) {
  throw new Error("invalid Component worker configuration");
}

const allowedImports = new Set(config.allowedImports);
const sandbox = Object.create(null);
Object.assign(sandbox, {
  Date: undefined,
  WebAssembly: undefined,
  console: undefined,
  crypto: undefined,
  fetch: undefined,
  performance: undefined,
  queueMicrotask: undefined,
  setImmediate: undefined,
  setInterval: undefined,
  setTimeout: undefined,
});
const context = createContext(sandbox, {
  codeGeneration: { strings: false, wasm: false },
  name: "sytui-component",
});
new Script("Math.random = () => 0.5; Object.freeze(Math);").runInContext(context);
const invoke = new Script("(runner, operation, request) => runner[operation](request)").runInContext(context);
const callFactory = new Script("(factory) => factory()").runInContext(context);
const parseRequest = new Script("(frame) => JSON.parse(frame)").runInContext(context);
const moduleCache = new Map();
let runnerPromise;

function sameStringList(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function resolveImport(specifier) {
  if (!allowedImports.has(specifier)) throw new Error("Component import denied");
  let module = moduleCache.get(specifier);
  if (module === undefined) {
    module = new SourceTextModule("export {};", {
      context,
      identifier: "sytui:capability/" + encodeURIComponent(specifier),
      importModuleDynamically: (childSpecifier) => resolveImport(childSpecifier),
    });
    moduleCache.set(specifier, module);
  }
  return module;
}

async function loadRunner() {
  const source = Buffer.from(config.artifactBytes, "base64").toString("utf8");
  const artifact = new SourceTextModule(source, {
    context,
    identifier: "sytui:artifact",
    initializeImportMeta: (meta) => {
      meta.url = "sytui:artifact";
    },
    importModuleDynamically: (specifier) => resolveImport(specifier),
  });
  await artifact.link((specifier) => resolveImport(specifier));
  await artifact.evaluate();
  const factory =
    typeof artifact.namespace.createComponentRunner === "function"
      ? artifact.namespace.createComponentRunner
      : artifact.namespace.default;
  if (typeof factory !== "function") throw new Error("Component artifact factory missing");
  const runner = callFactory(factory);
  const valid = new Script(
    "(value) => value !== null && typeof value === 'object' && typeof value.start === 'function' && typeof value.turn === 'function' && typeof value.stop === 'function' && typeof value.forceDispose === 'function'",
  ).runInContext(context)(runner);
  if (!valid) throw new Error("Component artifact runner malformed");
  return runner;
}

function getRunner() {
  if (runnerPromise === undefined) runnerPromise = loadRunner();
  return runnerPromise;
}

function validMessage(message) {
  return (
    isRecord(message) &&
    Object.keys(message).length === 3 &&
    Object.hasOwn(message, "id") &&
    Object.hasOwn(message, "operation") &&
    Object.hasOwn(message, "requestFrame") &&
    Number.isSafeInteger(message.id) &&
    ["start", "turn", "stop"].includes(message.operation) &&
    typeof message.requestFrame === "string" &&
    textEncoder.encode(message.requestFrame).byteLength <= config.messageBytes
  );
}

function respond(id, result) {
  parentPort.postMessage({ id, ...result });
}

async function handle(message) {
  if (!validMessage(message)) {
    if (isRecord(message) && Number.isSafeInteger(message.id)) respond(message.id, { ok: false, reason: "protocol" });
    return;
  }
  try {
    const request = parseRequest(message.requestFrame);
    if (
      message.operation === "start" &&
      (!isRecord(request) || !Array.isArray(request.imports) || !sameStringList(request.imports, config.allowedImports))
    ) {
      respond(message.id, { ok: false, reason: "protocol" });
      return;
    }
    const runner = await getRunner();
    const value = await invoke(runner, message.operation, request);
    if (message.operation === "stop") {
      respond(message.id, { ok: true, frame: "null" });
      return;
    }
    const frame = boundedJsonFrame(value, config.outputBytes);
    if (frame === null) {
      respond(message.id, { ok: false, reason: "output-limit" });
      return;
    }
    respond(message.id, { ok: true, frame });
  } catch {
    respond(message.id, { ok: false, reason: "runner" });
  }
}

let inFlight = false;
parentPort.on("message", (message) => {
  if (inFlight) {
    if (validMessage(message) && message.operation === "stop") {
      respond(message.id, { ok: true, frame: "null" });
      return;
    }
    if (isRecord(message) && Number.isSafeInteger(message.id)) respond(message.id, { ok: false, reason: "protocol" });
    return;
  }
  inFlight = true;
  void handle(message).finally(() => {
    inFlight = false;
  });
});
`;
