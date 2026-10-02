package main

import (
	"bufio"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"strings"
	"time"

	sytui "github.com/Synthryn/sytui/bindings/go"
)

type batch struct {
	stage       string
	transaction string
	hex         string
	bytes       []byte
}

type sample struct {
	Transaction string `json:"transaction"`
	ElapsedNS   int64  `json:"elapsedNs"`
	SubmitNS    int64  `json:"submitNs"`
	WaitNS      int64  `json:"waitNs"`
	DrainNS     int64  `json:"drainNs"`
	WireBytes   int    `json:"wireBytes"`
	WireHex     string `json:"wireHex"`
	Error       any    `json:"error"`
}

type operation struct {
	Stage       string `json:"stage"`
	Transaction string `json:"transaction"`
	WireBytes   int    `json:"wireBytes"`
	WireHex     string `json:"wireHex"`
}

func main() {
	if len(os.Args) != 3 || (os.Args[1] != "--cold" && os.Args[1] != "--warm") {
		fatal("usage: cross-language-benchmark-go --cold|--warm batches.tsv")
	}
	rows := readBatches(os.Args[2])
	owner, err := sytui.NewRuntime()
	must(err)
	defer owner.Close()
	session, err := owner.OpenSession(80, 24)
	must(err)
	defer session.Close()
	sessionID, err := session.SessionID()
	must(err)
	if sessionID != 1 {
		fatal("benchmark wire requires session 1")
	}
	initial := one(rows, "initial")
	operations := []operation{complete(session, initial)}
	var samples []sample
	if os.Args[1] == "--cold" {
		samples = []sample{measure(session, one(rows, "canonical"))}
		operations = append(operations, operationFor(one(rows, "canonical")))
	} else {
		operations = append(operations, complete(session, one(rows, "canonical")))
		for _, row := range rows {
			if row.stage == "warmup" {
				operations = append(operations, complete(session, row))
			}
		}
		for _, row := range rows {
			if row.stage == "sample" {
				samples = append(samples, measure(session, row))
				operations = append(operations, operationFor(row))
			}
		}
	}
	print(map[string]any{
		"schema": "sytui.language-overhead.worker", "language": "go", "version": runtime.Version(),
		"artifactPath": os.Getenv("SYTUI_CABI_ARTIFACT"), "operations": operations, "samples": samples,
	})
}

func readBatches(path string) []batch {
	file, err := os.Open(path)
	must(err)
	defer file.Close()
	var rows []batch
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		fields := strings.Split(scanner.Text(), "\t")
		if len(fields) != 3 {
			fatal("invalid batch input")
		}
		row := batch{stage: fields[0], transaction: fields[1], hex: fields[2]}
		row.bytes, err = hex.DecodeString(row.hex)
		must(err)
		rows = append(rows, row)
	}
	must(scanner.Err())
	return rows
}

func one(rows []batch, stage string) batch {
	for _, row := range rows {
		if row.stage == stage {
			return row
		}
	}
	fatal("missing " + stage + " batch")
	return batch{}
}

func complete(session *sytui.Session, item batch) operation {
	receipt, err := session.Submit(item.bytes)
	must(err)
	if !receipt.Accepted || fmt.Sprint(receipt.Transaction) != item.transaction {
		fatal("Go commit receipt mismatch")
	}
	events, err := session.DrainEvents(1)
	must(err)
	if len(events) != 1 || fmt.Sprint(events[0].Transaction) != item.transaction {
		fatal("Go commit event mismatch")
	}
	return operationFor(item)
}

func measure(session *sytui.Session, item batch) sample {
	start := time.Now()
	submitStart := time.Now()
	receipt, err := session.Submit(item.bytes)
	submitNS := time.Since(submitStart).Nanoseconds()
	must(err)
	if !receipt.Accepted || fmt.Sprint(receipt.Transaction) != item.transaction {
		fatal("Go commit receipt mismatch")
	}
	drainStart := time.Now()
	events, err := session.DrainEvents(1)
	drainNS := time.Since(drainStart).Nanoseconds()
	elapsedNS := time.Since(start).Nanoseconds()
	must(err)
	if len(events) != 1 || fmt.Sprint(events[0].Transaction) != item.transaction {
		fatal("Go commit event mismatch")
	}
	return sample{Transaction: item.transaction, ElapsedNS: elapsedNS, SubmitNS: submitNS, DrainNS: drainNS, WireBytes: len(item.bytes), WireHex: hex.EncodeToString(item.bytes), Error: nil}
}

func operationFor(item batch) operation {
	return operation{Stage: item.stage, Transaction: item.transaction, WireBytes: len(item.bytes), WireHex: hex.EncodeToString(item.bytes)}
}

func must(err error) {
	if err != nil {
		fatal(err.Error())
	}
}

func fatal(message string) {
	fmt.Fprintln(os.Stderr, message)
	os.Exit(1)
}

func print(value any) {
	if err := json.NewEncoder(os.Stdout).Encode(value); err != nil {
		fatal(err.Error())
	}
}
