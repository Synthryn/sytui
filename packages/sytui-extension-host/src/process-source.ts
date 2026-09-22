export const COMPONENT_PROCESS_SOURCE = String.raw`
import { readFileSync } from "node:fs";
import { createContext, Script, SourceTextModule } from "node:vm";

const textEncoder = new TextEncoder();
const textEncoderEncode = TextEncoder.prototype.encode;
const textDecoder = new TextDecoder("utf-8", { fatal: true });
const textDecoderDecode = TextDecoder.prototype.decode;
const reflectApply = Reflect.apply;
const uint8ArrayConstructor = Uint8Array;
const stringCharCodeAt = String.prototype.charCodeAt;
const stringCharAt = String.prototype.charAt;

function encodeUtf8(value) {
  return reflectApply(textEncoderEncode, textEncoder, [value]);
}

function decodeUtf8(value) {
  return reflectApply(textDecoderDecode, textDecoder, [value]);
}

function writeUint32Be(value, length, offset) {
  value[offset] = Math.floor(length / 0x1000000) & 0xff;
  value[offset + 1] = Math.floor(length / 0x10000) & 0xff;
  value[offset + 2] = Math.floor(length / 0x100) & 0xff;
  value[offset + 3] = length & 0xff;
}

function readUint32Be(value, offset) {
  return (
    ((value[offset] ?? 0) << 24) |
    ((value[offset + 1] ?? 0) << 16) |
    ((value[offset + 2] ?? 0) << 8) |
    (value[offset + 3] ?? 0)
  ) >>> 0;
}

function concatBytes(left, right) {
  const output = new uint8ArrayConstructor(left.byteLength + right.byteLength);
  for (let index = 0; index < left.byteLength; index += 1) output[index] = left[index] ?? 0;
  for (let index = 0; index < right.byteLength; index += 1) {
    output[left.byteLength + index] = right[index] ?? 0;
  }
  return output;
}

function copyBytes(value, start, end) {
  const output = new uint8ArrayConstructor(end - start);
  for (let index = start; index < end; index += 1) output[index - start] = value[index] ?? 0;
  return output;
}

const base64Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64Value(value, offset) {
  const code = reflectApply(stringCharCodeAt, value, [offset]);
  if (code === 61) return -2;
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 97 + 26;
  if (code >= 48 && code <= 57) return code - 48 + 52;
  if (code === 43) return 62;
  if (code === 47) return 63;
  return -1;
}

function encodeBase64(value) {
  let output = "";
  for (let offset = 0; offset < value.byteLength; offset += 3) {
    const first = value[offset] ?? 0;
    const hasSecond = offset + 1 < value.byteLength;
    const hasThird = offset + 2 < value.byteLength;
    const second = hasSecond ? value[offset + 1] ?? 0 : 0;
    const third = hasThird ? value[offset + 2] ?? 0 : 0;
    output += reflectApply(stringCharAt, base64Alphabet, [first >> 2]);
    output += reflectApply(stringCharAt, base64Alphabet, [((first & 3) << 4) | (second >> 4)]);
    output += hasSecond
      ? reflectApply(stringCharAt, base64Alphabet, [((second & 15) << 2) | (third >> 6)])
      : "=";
    output += hasThird ? reflectApply(stringCharAt, base64Alphabet, [third & 63]) : "=";
  }
  return output;
}

function decodeBase64(value) {
  if (value.length === 0 || value.length % 4 !== 0) throw new Error("invalid artifact bytes");
  let padding = 0;
  if (reflectApply(stringCharCodeAt, value, [value.length - 1]) === 61) padding += 1;
  if (reflectApply(stringCharCodeAt, value, [value.length - 2]) === 61) padding += 1;
  if (padding > 2) throw new Error("invalid artifact bytes");
  const byteLength = (value.length / 4) * 3 - padding;
  if (byteLength <= 0) throw new Error("invalid artifact bytes");
  const output = new uint8ArrayConstructor(byteLength);
  let outputOffset = 0;
  for (let offset = 0; offset < value.length; offset += 4) {
    const finalGroup = offset + 4 === value.length;
    const first = base64Value(value, offset);
    const second = base64Value(value, offset + 1);
    const third = base64Value(value, offset + 2);
    const fourth = base64Value(value, offset + 3);
    if (first < 0 || second < 0 || third < -2 || fourth < -2) throw new Error("invalid artifact bytes");
    if (!finalGroup && (third < 0 || fourth < 0)) throw new Error("invalid artifact bytes");
    if (third === -2 && (!finalGroup || fourth !== -2 || (second & 15) !== 0)) {
      throw new Error("invalid artifact bytes");
    }
    if (fourth === -2 && (third === -1 || (third >= 0 && (third & 3) !== 0))) throw new Error("invalid artifact bytes");
    output[outputOffset] = (first << 2) | (second >> 4);
    outputOffset += 1;
    if (outputOffset < byteLength && third >= 0) {
      output[outputOffset] = ((second & 15) << 4) | (third >> 2);
      outputOffset += 1;
    }
    if (outputOffset < byteLength && fourth >= 0) {
      output[outputOffset] = ((third & 3) << 6) | fourth;
      outputOffset += 1;
    }
  }
  if (encodeBase64(output) !== value) throw new Error("invalid artifact bytes");
  return output;
}

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const config = JSON.parse(readFileSync(3, "utf8"));
if (
  !isRecord(config) ||
  Object.keys(config).length !== 6 ||
  typeof config.artifactBytes !== "string" ||
  !Array.isArray(config.allowedImports) ||
  !config.allowedImports.every((value) => typeof value === "string") ||
  !Number.isSafeInteger(config.memoryBytes) ||
  !Number.isSafeInteger(config.stackBytes) ||
  !Number.isSafeInteger(config.messageBytes) ||
  !Number.isSafeInteger(config.outputBytes)
) {
  throw new Error("invalid Component process configuration");
}

const PROCESS_FRAME_OVERHEAD_BYTES = 4 * 1024;
const COMPONENT_PROCESS_ERROR_CODES = new Set([
  "AggregateError",
  "EvalError",
  "Error",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
]);
const processFrameLimit = Math.max(config.messageBytes, config.outputBytes) * 2 + PROCESS_FRAME_OVERHEAD_BYTES;
function writeProcessFrame(value) {
  const frame = JSON.stringify(value);
  const payload = encodeUtf8(frame);
  if (payload.byteLength > processFrameLimit) throw new Error("Component process frame exceeded its limit");
  const packet = new uint8ArrayConstructor(payload.byteLength + 4);
  writeUint32Be(packet, payload.byteLength, 0);
  for (let index = 0; index < payload.byteLength; index += 1) packet[index + 4] = payload[index] ?? 0;
  process.stdout.write(packet);
}

const allowedImports = new Set(config.allowedImports);
const sandbox = Object.create(null);
// The process RSS watchdog covers native/backing-store memory; the VM also
// removes allocation APIs that would make guest memory attribution ambiguous.
Object.assign(sandbox, {
  ArrayBuffer: undefined,
  BigInt64Array: undefined,
  BigUint64Array: undefined,
  Buffer: undefined,
  Date: undefined,
  DataView: undefined,
  WebAssembly: undefined,
  SharedArrayBuffer: undefined,
  Atomics: undefined,
  Float32Array: undefined,
  Float64Array: undefined,
  Int8Array: undefined,
  Int16Array: undefined,
  Int32Array: undefined,
  Uint8Array: undefined,
  Uint8ClampedArray: undefined,
  Uint16Array: undefined,
  Uint32Array: undefined,
  console: undefined,
  crypto: undefined,
  fetch: undefined,
  global: undefined,
  module: undefined,
  parentPort: undefined,
  process: undefined,
  performance: undefined,
  queueMicrotask: undefined,
  require: undefined,
  setImmediate: undefined,
  setInterval: undefined,
  setTimeout: undefined,
});
const context = createContext(sandbox, {
  codeGeneration: { strings: false, wasm: false },
  name: "sytui-component",
});
new Script("Math.random = () => 0.5; Object.freeze(Math);").runInContext(context);
const invokeAndSerialize = new Script(
  "(function () {" +
    "  const frameChunkLength = 256;" +
    "  const maxFrameDepth = 256;" +
    "  const setConstructor = Set;" +
    "  const promiseConstructor = Promise;" +
    "  const promiseResolve = Promise.resolve;" +
    "  const promiseThen = Promise.prototype.then;" +
    "  const reflectApply = Reflect.apply;" +
    "  const arrayIsArray = Array.isArray;" +
    "  const arrayPush = Array.prototype.push;" +
    "  const arrayJoin = Array.prototype.join;" +
    "  const objectKeys = Object.keys;" +
    "  const objectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;" +
    "  const objectGetPrototypeOf = Object.getPrototypeOf;" +
    "  const objectHasOwn = Object.hasOwn;" +
    "  const objectIs = Object.is;" +
    "  const numberIsFinite = Number.isFinite;" +
    "  const numberIsSafeInteger = Number.isSafeInteger;" +
    "  const numberToString = Number.prototype.toString;" +
    "  const stringConstructor = String;" +
    "  const stringCharAt = String.prototype.charAt;" +
    "  const stringCharCodeAt = String.prototype.charCodeAt;" +
    "  const stringPadStart = String.prototype.padStart;" +
    "  const setHas = Set.prototype.has;" +
    "  const setAdd = Set.prototype.add;" +
    "  const setDelete = Set.prototype.delete;" +
    "  const componentErrorCodes = new setConstructor(['AggregateError', 'EvalError', 'Error', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError']);" +
    "  const componentErrorCode = (cause) => {" +
    "    if (cause === null || (typeof cause !== 'object' && typeof cause !== 'function')) return 'Error';" +
    "    try {" +
    "      let current = cause;" +
    "      for (let depth = 0; current !== null && depth < 8; depth += 1) {" +
    "        const descriptor = objectGetOwnPropertyDescriptor(current, 'name');" +
    "        if (descriptor !== undefined && objectHasOwn(descriptor, 'value')) {" +
    "          const name = descriptor.value;" +
    "          return typeof name === 'string' && reflectApply(setHas, componentErrorCodes, [name]) ? name : 'Error';" +
    "        }" +
    "        current = objectGetPrototypeOf(current);" +
    "      }" +
    "    } catch {}" +
    "    return 'Error';" +
    "  };" +
    "  const quote = String.fromCharCode(34);" +
    "  const backslash = String.fromCharCode(92);" +
    "  const utf8ByteLength = (value) => {" +
    "    let bytes = 0;" +
    "    for (let index = 0; index < value.length; index += 1) {" +
    "      const code = reflectApply(stringCharCodeAt, value, [index]);" +
    "      if (code <= 0x7f) bytes += 1;" +
    "      else if (code <= 0x7ff) bytes += 2;" +
    "      else if (code >= 0xd800 && code <= 0xdbff) {" +
    "        const next = reflectApply(stringCharCodeAt, value, [index + 1]);" +
    "        if (next >= 0xdc00 && next <= 0xdfff) { bytes += 4; index += 1; }" +
    "        else bytes += 3;" +
    "      } else bytes += 3;" +
    "    }" +
    "    return bytes;" +
    "  };" +
    "  const boundedJsonFrame = (value, limit) => {" +
    "    if (!numberIsSafeInteger(limit) || limit < 2) return null;" +
    "    const parts = [];" +
    "    const active = new setConstructor();" +
    "    let bytes = 0;" +
    "    const append = (part) => {" +
    "      const partBytes = utf8ByteLength(part);" +
    "      if (partBytes > limit - bytes) return false;" +
    "      bytes += partBytes;" +
    "      reflectApply(arrayPush, parts, [part]);" +
    "      return true;" +
    "    };" +
    "    const appendString = (value) => {" +
    "      if (!append(quote)) return false;" +
    "      let chunk = '';" +
    "      const flush = () => {" +
    "        if (chunk.length === 0) return true;" +
    "        const result = append(chunk);" +
    "        chunk = '';" +
    "        return result;" +
    "      };" +
    "      for (let index = 0; index < value.length; index += 1) {" +
    "        const code = reflectApply(stringCharCodeAt, value, [index]);" +
    "        let escaped = null;" +
    "        if (code === 0x22) escaped = backslash + quote;" +
    "        else if (code === 0x5c) escaped = backslash + backslash;" +
    "        else if (code === 0x08) escaped = backslash + 'b';" +
    "        else if (code === 0x0c) escaped = backslash + 'f';" +
    "        else if (code === 0x0a) escaped = backslash + 'n';" +
    "        else if (code === 0x0d) escaped = backslash + 'r';" +
    "        else if (code === 0x09) escaped = backslash + 't';" +
    "        else if (code < 0x20) escaped = backslash + 'u' + reflectApply(stringPadStart, reflectApply(numberToString, code, [16]), [4, '0']);" +
    "        else if (code >= 0xd800 && code <= 0xdfff) {" +
    "          const next = reflectApply(stringCharCodeAt, value, [index + 1]);" +
    "          if (code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {" +
    "            chunk += reflectApply(stringCharAt, value, [index]) + reflectApply(stringCharAt, value, [index + 1]);" +
    "            index += 1;" +
    "          } else escaped = backslash + 'u' + reflectApply(stringPadStart, reflectApply(numberToString, code, [16]), [4, '0']);" +
    "        } else chunk += reflectApply(stringCharAt, value, [index]);" +
    "        if (escaped !== null) {" +
    "          if (!flush() || !append(escaped)) return false;" +
    "        } else if (chunk.length >= frameChunkLength && !flush()) return false;" +
    "      }" +
    "      return flush() && append(quote);" +
    "    };" +
    "    const write = (current, depth) => {" +
    "      if (depth > maxFrameDepth) return false;" +
    "      if (current === null) return append('null');" +
    "      if (typeof current === 'boolean') return append(current ? 'true' : 'false');" +
    "      if (typeof current === 'number') return numberIsFinite(current) && append(objectIs(current, -0) ? '0' : reflectApply(stringConstructor, undefined, [current]));" +
    "      if (typeof current === 'string') return appendString(current);" +
    "      if (typeof current !== 'object') return false;" +
    "      if (reflectApply(setHas, active, [current])) return false;" +
    "      reflectApply(setAdd, active, [current]);" +
    "      try {" +
    "        if (arrayIsArray(current)) {" +
    "          if (!append('[')) return false;" +
    "          for (let index = 0; index < current.length; index += 1) {" +
    "            if (index > 0 && !append(',')) return false;" +
    "            const descriptor = objectGetOwnPropertyDescriptor(current, reflectApply(stringConstructor, undefined, [index]));" +
    "            if (descriptor === undefined || !objectHasOwn(descriptor, 'value') || !write(descriptor.value, depth + 1)) return false;" +
    "          }" +
    "          return append(']');" +
    "        }" +
    "        if (!append('{')) return false;" +
    "        const keys = objectKeys(current);" +
    "        for (let index = 0; index < keys.length; index += 1) {" +
    "          const key = keys[index];" +
    "          if (key === undefined) return false;" +
    "          if (index > 0 && !append(',')) return false;" +
    "          const descriptor = objectGetOwnPropertyDescriptor(current, key);" +
    "          if (descriptor === undefined || !objectHasOwn(descriptor, 'value') || !appendString(key) || !append(':') || !write(descriptor.value, depth + 1)) return false;" +
    "        }" +
    "        return append('}');" +
    "      } finally {" +
    "        reflectApply(setDelete, active, [current]);" +
    "      }" +
    "    };" +
    "    try { return write(value, 0) ? reflectApply(arrayJoin, parts, ['']) : null; } catch { return null; }" +
    "  };" +
    "  return (runner, operation, request, outputLimit) => {" +
    "    let settled = false;" +
    "    const finish = (status, frame, errorCode) => { if (settled) return; settled = true; globalThis.__sytuiCompletion = errorCode === undefined ? { status, frame } : { status, frame, errorCode }; };" +
    "    let value;" +
    "    try {" +
    "      const method = runner[operation];" +
    "      if (typeof method !== 'function') { finish(0, ''); return; }" +
    "      value = reflectApply(method, runner, [request]);" +
    "    } catch (cause) { finish(0, '', componentErrorCode(cause)); return; }" +
    "    let promise;" +
    "    try { promise = reflectApply(promiseResolve, promiseConstructor, [value]); } catch (cause) { finish(0, '', componentErrorCode(cause)); return; }" +
    "    const onFulfilled = (result) => {" +
    "      try {" +
    "        if (operation === 'stop') { finish(1, 'null'); return; }" +
    "        const frame = boundedJsonFrame(result, outputLimit);" +
    "        finish(frame === null ? 2 : 1, frame === null ? '' : frame);" +
    "      } catch { finish(0, ''); }" +
    "    };" +
    "    const onRejected = (cause) => finish(0, '', componentErrorCode(cause));" +
    "    try { reflectApply(promiseThen, promise, [onFulfilled, onRejected]); } catch { finish(0, ''); }" +
    "  };" +
  "})()",
).runInContext(context);
const beginExecution = new Script(
  "globalThis.__sytuiCompletion = null;" +
    "globalThis.__sytuiInvoke(globalThis.__sytuiRunner, globalThis.__sytuiOperation, JSON.parse(globalThis.__sytuiRequestFrame), globalThis.__sytuiOutputBytes);",
);
context.__sytuiInvoke = invokeAndSerialize;
const moduleCache = new Map();
let runnerPromise;
let loadedRunner;

function sameStringList(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function capabilityModule(specifier) {
  if (!allowedImports.has(specifier)) throw new Error("Component import denied");
  let record = moduleCache.get(specifier);
  if (record === undefined) {
    const module = new SourceTextModule("export {};", {
      context,
      identifier: "sytui:capability/" + encodeURIComponent(specifier),
      importModuleDynamically: (childSpecifier) => loadAdmittedModule(childSpecifier),
    });
    record = { module, linkPromise: undefined, evaluatePromise: undefined };
    moduleCache.set(specifier, record);
  }
  return record;
}

function linkAdmittedModule(record) {
  if (record.linkPromise === undefined) {
    record.linkPromise = Promise.resolve()
      .then(() => {
        if (record.module.status === "unlinked") {
          return record.module.link((childSpecifier) => capabilityModule(childSpecifier).module);
        }
        return undefined;
      })
      .then(() => undefined);
  }
  return record.linkPromise;
}

function loadAdmittedModule(specifier) {
  const record = capabilityModule(specifier);
  if (record.evaluatePromise === undefined) {
    record.evaluatePromise = linkAdmittedModule(record)
      .then(() => record.module.evaluate())
      .then(() => record.module);
  }
  return record.evaluatePromise;
}

function resolveImport(specifier) {
  return capabilityModule(specifier).module;
}

async function loadRunner() {
  const source = decodeUtf8(decodeBase64(config.artifactBytes));
  const artifact = new SourceTextModule(source, {
    context,
    identifier: "sytui:artifact",
    initializeImportMeta: (meta) => {
      meta.url = "sytui:artifact";
    },
    importModuleDynamically: (specifier) => loadAdmittedModule(specifier),
  });
  await artifact.link((specifier) => resolveImport(specifier));
  await artifact.evaluate();
  const factory =
    typeof artifact.namespace.createComponentRunner === "function"
      ? artifact.namespace.createComponentRunner
      : artifact.namespace.default;
  if (typeof factory !== "function") throw new Error("Component artifact factory missing");
  context.__sytuiFactory = factory;
  new Script(
    "globalThis.__sytuiRunner = globalThis.__sytuiFactory(); delete globalThis.__sytuiFactory;" +
      "globalThis.__sytuiRunnerValid = globalThis.__sytuiRunner !== null && typeof globalThis.__sytuiRunner === 'object' &&" +
      "typeof globalThis.__sytuiRunner.start === 'function' && typeof globalThis.__sytuiRunner.turn === 'function' &&" +
      "typeof globalThis.__sytuiRunner.stop === 'function' && typeof globalThis.__sytuiRunner.forceDispose === 'function';",
  ).runInContext(context);
  const valid = context.__sytuiRunnerValid;
  delete context.__sytuiRunnerValid;
  if (valid !== true) throw new Error("Component artifact runner malformed");
  loadedRunner = context.__sytuiRunner;
}

function getRunner() {
  if (runnerPromise === undefined) runnerPromise = loadRunner();
  return runnerPromise;
}

function executeInVm(operation, requestFrame) {
  return new Promise((resolve) => {
    context.__sytuiOperation = operation;
    context.__sytuiRequestFrame = requestFrame;
    context.__sytuiOutputBytes = config.outputBytes;
    try {
      beginExecution.runInContext(context);
    } catch {
      resolve({ kind: 'runner' });
      return;
    }
    const poll = () => {
      const completion = context.__sytuiCompletion;
      if (isRecord(completion)) {
        const hasDiagnostic = Object.hasOwn(completion, "errorCode");
        const expectedKeys = hasDiagnostic
          ? ["errorCode", "frame", "status"]
          : ["frame", "status"];
        if (
          Object.keys(completion).length === expectedKeys.length &&
          expectedKeys.every((key) => Object.hasOwn(completion, key))
        ) {
          const status = completion.status;
          const frame = completion.frame;
          delete context.__sytuiOperation;
          delete context.__sytuiRequestFrame;
          delete context.__sytuiOutputBytes;
          if (status === 1 && !hasDiagnostic && typeof frame === 'string') {
            resolve({ kind: 'ok', frame });
          } else if (status === 2 && !hasDiagnostic) {
            resolve({ kind: 'output-limit' });
          } else if (status === 0) {
            const code = completion.errorCode;
            resolve(
              hasDiagnostic &&
                typeof code === "string" &&
                COMPONENT_PROCESS_ERROR_CODES.has(code)
                ? { kind: "runner", diagnostic: { code, operation } }
                : { kind: "runner" },
            );
          } else {
            resolve({ kind: 'runner' });
          }
          return;
        }
      }
      setImmediate(poll);
    };
    poll();
  });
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
    encodeUtf8(message.requestFrame).byteLength <= config.messageBytes
  );
}

function respond(id, result) {
  writeProcessFrame({ id, ...result });
}

async function handle(message) {
  if (!validMessage(message)) {
    if (isRecord(message) && Number.isSafeInteger(message.id)) respond(message.id, { ok: false, reason: "protocol" });
    return;
  }
  try {
    const request = JSON.parse(message.requestFrame);
    if (
      message.operation === "start" &&
      (!isRecord(request) || !Array.isArray(request.imports) || !sameStringList(request.imports, config.allowedImports))
    ) {
      respond(message.id, { ok: false, reason: "protocol" });
      return;
    }
    // Loading and factory execution are deliberately part of the first start
    // request. The ready handshake only proves that the fixed process
    // bootstrap is alive; it must never execute artifact code.
    if (message.operation === "start") await getRunner();
    if (loadedRunner === undefined) throw new Error('Component artifact runner missing');
    const result = await executeInVm(message.operation, message.requestFrame);
    if (result.kind === 'runner') {
      respond(
        message.id,
        result.diagnostic === undefined
          ? { ok: false, reason: "runner" }
          : { ok: false, reason: "runner", diagnostic: result.diagnostic },
      );
      return;
    }
    if (result.kind === 'output-limit') {
      respond(message.id, { ok: false, reason: "output-limit" });
      return;
    }
    respond(message.id, { ok: true, frame: result.frame });
  } catch {
    respond(message.id, { ok: false, reason: "runner" });
  }
}

let inFlight = false;
let input = new uint8ArrayConstructor(0);

function receiveInput(chunk) {
  if (input.byteLength + chunk.byteLength > processFrameLimit + 4) {
    throw new Error("Component process input exceeded its frame limit");
  }
  input = concatBytes(input, chunk);
  while (input.byteLength >= 4) {
    const payloadBytes = readUint32Be(input, 0);
    if (payloadBytes > processFrameLimit || input.byteLength < payloadBytes + 4) {
      if (payloadBytes > processFrameLimit) throw new Error("Component process frame exceeded its limit");
      return;
    }
    const payload = decodeUtf8(copyBytes(input, 4, payloadBytes + 4));
    input = copyBytes(input, payloadBytes + 4, input.byteLength);
    let message;
    try {
      message = JSON.parse(payload);
    } catch {
      throw new Error("Component process request is not JSON");
    }
    receiveMessage(message);
  }
}

function receiveMessage(message) {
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
}

function enforceResidentLimit() {
  if (process.memoryUsage().rss > config.memoryBytes) {
    writeProcessFrame({ kind: "resource-limit" });
    process.exitCode = 70;
    process.stdin.destroy();
  }
}

process.on("uncaughtException", () => {
  process.exitCode = 70;
  process.stdin.destroy();
});
process.on("unhandledRejection", () => {
  process.exitCode = 70;
  process.stdin.destroy();
});
const residentTimer = setInterval(enforceResidentLimit, 10);
residentTimer.unref();
// Do not evaluate the artifact before the host has admitted and deadline-bound
// the first start call. This handshake is intentionally bootstrap-only.
writeProcessFrame({ kind: "ready" });
process.stdin.on("data", receiveInput);
process.stdin.on("error", () => {
  process.exitCode = 70;
});
`;
