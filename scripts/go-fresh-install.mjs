#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GO_MODULE = "github.com/Synthryn/sytui/bindings/go";
const NATIVE_LIBRARY = Object.freeze({
  darwin: "libsytui_cabi.dylib",
  linux: "libsytui_cabi.so",
})[process.platform];
const CONSUMER = `package main

import (
	"errors"
	"fmt"

	sytui "github.com/Synthryn/sytui/bindings/go"
)

func must(err error) {
	if err != nil {
		panic(err)
	}
}

func main() {
	runtimeOwner, err := sytui.NewRuntime()
	must(err)
	defer runtimeOwner.Close()

	session, err := runtimeOwner.OpenSession(20, 5)
	must(err)
	defer session.Close()

	reconciler, err := sytui.NewReconcilerForSession(session)
	must(err)
	receipt, _, err := reconciler.Submit(sytui.View(sytui.Text("fresh Go module")))
	must(err)
	events, err := session.DrainEvents(1)
	must(err)
	output, err := session.DrainOutput()
	must(err)
	if !receipt.Accepted || len(events) != 1 || events[0].Transaction != receipt.Transaction {
		panic("fresh Go module did not receive its commit event")
	}
	if output.Transaction != receipt.Transaction || len(output.Bytes) == 0 {
		panic("fresh Go module did not render its frame")
	}

	must(session.Close())
	if _, err := session.ID(); !errors.Is(err, sytui.ErrClosed) {
		panic("fresh Go module session remained open")
	}
	must(runtimeOwner.Close())
	fmt.Println("sytui-go-fresh-ok")
}
`;

function run(command, args, cwd, environment) {
  return execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    env: environment,
    maxBuffer: 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function requireFile(path, label) {
  if (!existsSync(path)) throw new Error(`${label} is missing: ${path}`);
}

function main() {
  if (NATIVE_LIBRARY === undefined) {
    throw new Error("fresh Go module smoke supports only native macOS and Linux builds");
  }
  requireFile(join(ROOT, "crates", "sytui-cabi", "include", "sytui_cabi.h"), "C ABI header");
  requireFile(join(ROOT, "target", "debug", NATIVE_LIBRARY), "C ABI dynamic library");

  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-go-fresh-"));
  try {
    const home = join(temporaryDirectory, "home");
    const cache = join(temporaryDirectory, "cache");
    const binaryDirectory = join(temporaryDirectory, "bin");
    const consumerDirectory = join(temporaryDirectory, "consumer");
    for (const directory of [home, cache, binaryDirectory, consumerDirectory]) {
      mkdirSync(directory, { recursive: true });
    }
    const baseEnvironment = { ...process.env };
    delete baseEnvironment.GOARCH;
    delete baseEnvironment.GOOS;
    const environment = {
      ...baseEnvironment,
      CGO_CFLAGS: "",
      CGO_ENABLED: "1",
      CGO_CPPFLAGS: "",
      CGO_LDFLAGS: "",
      DYLD_FALLBACK_LIBRARY_PATH: "",
      DYLD_LIBRARY_PATH: "",
      GOBIN: binaryDirectory,
      GOCACHE: cache,
      GOENV: "off",
      GOFLAGS: "",
      GOMODCACHE: run("go", ["env", "GOMODCACHE"], ROOT, baseEnvironment).trim(),
      GOPROXY: "off",
      GOSUMDB: "off",
      GOWORK: "off",
      HOME: home,
      LD_LIBRARY_PATH: "",
      LIBRARY_PATH: "",
    };
    writeFileSync(join(consumerDirectory, "main.go"), CONSUMER);
    run("go", ["mod", "init", "example.invalid/sytui-go-fresh"], consumerDirectory, environment);
    run(
      "go",
      ["mod", "edit", `-replace=${GO_MODULE}=${join(ROOT, "bindings", "go")}`],
      consumerDirectory,
      environment,
    );
    run("go", ["get", `${GO_MODULE}@v0.0.0`], consumerDirectory, environment);
    run("go", ["install", "-buildvcs=false", "."], consumerDirectory, environment);
    const binary = join(binaryDirectory, "sytui-go-fresh");
    requireFile(binary, "installed fresh Go consumer");
    run("go", ["build", "-buildvcs=false", "-o", binary, "."], consumerDirectory, environment);
    const output = run(binary, [], consumerDirectory, environment).trim();
    if (output !== "sytui-go-fresh-ok")
      throw new Error("fresh Go module returned unexpected output");
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
  process.stdout.write(`sytui: fresh Go module passed (${process.platform}/${process.arch})\n`);
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`sytui: fresh Go module failed: ${message}\n`);
  process.exitCode = 1;
}
