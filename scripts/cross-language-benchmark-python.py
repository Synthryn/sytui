#!/usr/bin/env python3
"""Measure PyO3 completed commits using the shared canonical batch bytes."""

import importlib.util
import json
import sys
import time

import sytui

MODE = sys.argv[1] if len(sys.argv) > 1 else ""
PATH = sys.argv[2] if len(sys.argv) > 2 else ""
if MODE not in ("--cold", "--warm") or not PATH:
    raise SystemExit("usage: cross-language-benchmark-python.py --cold|--warm batches.tsv")

records = []
with open(PATH, encoding="utf-8") as batch_file:
    for line in batch_file:
        stage, transaction, hexadecimal = line.rstrip("\n").split("\t")
        records.append({"stage": stage, "transaction": transaction, "hex": hexadecimal, "bytes": bytes.fromhex(hexadecimal)})
session = sytui.create_session(80, 24)
if session.session_id() != 1:
    raise RuntimeError("benchmark wire requires session 1")
native_spec = importlib.util.find_spec("sytui.sytui")
if native_spec is None or native_spec.origin is None:
    raise RuntimeError("fresh PyO3 extension is unavailable")

operations = []


def one(stage):
    return next(record for record in records if record["stage"] == stage)


def operation(item):
    return {
        "stage": item["stage"],
        "transaction": item["transaction"],
        "wireBytes": len(item["bytes"]),
        "wireHex": item["bytes"].hex(),
    }


def complete(item):
    receipt = session.submit(item["bytes"])
    if not receipt.accepted or str(receipt.transaction) != item["transaction"]:
        raise RuntimeError("Python commit receipt mismatch")
    events = session.drain_events(1)
    if len(events) != 1 or str(events[0].transaction) != item["transaction"]:
        raise RuntimeError("Python commit event mismatch")
    operations.append(operation(item))


def measure(item):
    start = time.perf_counter_ns()
    submit_start = time.perf_counter_ns()
    receipt = session.submit(item["bytes"])
    submit_ns = time.perf_counter_ns() - submit_start
    if not receipt.accepted or str(receipt.transaction) != item["transaction"]:
        raise RuntimeError("Python commit receipt mismatch")
    drain_start = time.perf_counter_ns()
    events = session.drain_events(1)
    drain_ns = time.perf_counter_ns() - drain_start
    elapsed_ns = time.perf_counter_ns() - start
    if len(events) != 1 or str(events[0].transaction) != item["transaction"]:
        raise RuntimeError("Python commit event mismatch")
    operations.append(operation(item))
    return {
        "transaction": item["transaction"],
        "elapsedNs": elapsed_ns,
        "submitNs": submit_ns,
        "waitNs": 0,
        "drainNs": drain_ns,
        "wireBytes": len(item["bytes"]),
        "wireHex": item["bytes"].hex(),
        "error": None,
    }


try:
    complete(one("initial"))
    if MODE == "--cold":
        samples = [measure(one("canonical"))]
    else:
        complete(one("canonical"))
        for item in (record for record in records if record["stage"] == "warmup"):
            complete(item)
        samples = [measure(item) for item in records if item["stage"] == "sample"]
    print(
        json.dumps(
            {
                "schema": "sytui.language-overhead.worker",
                "language": "python",
                "version": sys.version.split()[0],
                "modulePath": sytui.__file__,
                "nativePath": native_spec.origin,
                "operations": operations,
                "samples": samples,
            },
            separators=(",", ":"),
        )
    )
finally:
    session.close()
