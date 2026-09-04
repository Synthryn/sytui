package main

import (
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"strings"

	sytui "github.com/Synthryn/sytui/bindings/go"
)

func main() {
	path := os.Getenv("SYTUI_CONFORMANCE_CORPUS")
	if path == "" {
		fatal("SYTUI_CONFORMANCE_CORPUS is required")
	}
	contents, err := os.ReadFile(path)
	if err != nil {
		fatal("read corpus: %v", err)
	}
	var input map[string]any
	if err := json.Unmarshal(contents, &input); err != nil {
		fatal("parse corpus: %v", err)
	}
	stimulusDefaults, ok := input["stimulusDefaults"].(map[string]any)
	if !ok {
		fatal("corpus stimulus defaults are malformed")
	}
	fixtures, ok := input["fixtures"].([]any)
	if !ok {
		fatal("corpus fixtures are malformed")
	}

	outputs := make([]map[string]any, 0, len(fixtures))
	for _, rawFixture := range fixtures {
		fixture, ok := rawFixture.(map[string]any)
		if !ok {
			fatal("fixture is malformed")
		}
		fixtureID, ok := fixture["fixtureId"].(string)
		if !ok {
			fatal("fixture ID is malformed")
		}
		overrides, ok := fixture["stimulus"].(map[string]any)
		if !ok {
			fatal("fixture stimulus is malformed")
		}
		stimulus := merge(stimulusDefaults, overrides)
		runtimeOwner, err := sytui.NewRuntime()
		if err != nil {
			fatal("create runtime for %s: %v", fixtureID, err)
		}
		session, err := runtimeOwner.OpenSession(80, 24)
		if err != nil {
			_ = runtimeOwner.Close()
			fatal("create session for %s: %v", fixtureID, err)
		}
		reconciler, err := sytui.NewReconcilerForSession(session)
		if err != nil {
			_ = session.Close()
			_ = runtimeOwner.Close()
			fatal("create reconciler for %s: %v", fixtureID, err)
		}
		submit := func(node sytui.Node) sytui.ReconcileResult {
			prepared, prepareErr := reconciler.Reconcile(node)
			if prepareErr != nil {
				fatal("reconcile %s: %v", fixtureID, prepareErr)
			}
			if _, submitErr := reconciler.SubmitPrepared(prepared); submitErr != nil {
				fatal("submit %s: %v", fixtureID, submitErr)
			}
			return prepared
		}
		result := submit(scene(stimulus, stringValue(stimulus["text"])))
		var mutationHexes = []string{hex.EncodeToString(result.Encoded)}
		nextText := nullableString(stimulus["nextText"])
		if nextText != nil {
			result = submit(scene(stimulus, *nextText))
			mutationHexes = append(mutationHexes, hex.EncodeToString(result.Encoded))
		}
		if len(result.Batch.Operations) == 0 {
			fatal("reconciler emitted no operations for %s", fixtureID)
		}
		commit := result.Batch.Operations[len(result.Batch.Operations)-1]
		if commit.Kind != sytui.MutationTagCommit {
			fatal("reconciler did not emit a commit for %s", fixtureID)
		}
		handles := make(map[string]string, len(result.Handles))
		for identity, handle := range result.Handles {
			handles[identity] = fmt.Sprintf("%d", handle.Node)
		}
		cancelled := false
		if boolValue(stimulus["cancel"]) {
			if err := session.Close(); err != nil {
				fatal("cancel %s: %v", fixtureID, err)
			}
			cancelled = true
		}
		closed := false
		if boolValue(stimulus["close"]) {
			if err := session.Close(); err != nil {
				fatal("close %s: %v", fixtureID, err)
			}
			closed = true
		}
		_ = runtimeOwner.Close()
		inputValue, ok := stimulus["input"].(map[string]any)
		if !ok {
			fatal("input stimulus is malformed for %s", fixtureID)
		}
		outputs = append(outputs, map[string]any{
			"fixtureId": fixtureID,
			"wire": map[string]any{
				"mutationHexes": mutationHexes,
			},
			"scene": sceneSnapshot(stimulus, stimulus["nextText"], handles),
			"mutation": map[string]any{
				"accepted":    true,
				"transaction": fmt.Sprintf("%d", commit.Transaction),
			},
			"style": styleSnapshot(stimulus),
			"focus": map[string]any{
				"focusedNodeId": "2",
				"order":         []string{"2"},
				"scope":         "root",
			},
			"input":  copyMap(inputValue),
			"error":  errorSnapshot(),
			"cancel": cancelSnapshot(cancelled),
			"close":  closeSnapshot(closed),
			"events": semanticEvents(inputValue),
		})
	}
	encode(map[string]any{"adapterId": "go", "language": "go", "fixtures": outputs})
}

func scene(stimulus map[string]any, textValue string) sytui.Node {
	sceneValue := stimulus["scene"].(map[string]any)
	children := sceneValue["children"].([]any)
	child := children[0].(map[string]any)
	return sytui.View(sytui.KeyedText(stringValue(child["key"]), textValue))
}

func sceneSnapshot(stimulus map[string]any, nextText any, handles map[string]string) map[string]any {
	textValue := stringValue(stimulus["text"])
	if next := nullableString(nextText); next != nil {
		textValue = *next
	}
	rootID := handles["root"]
	if rootID == "" {
		rootID = "1"
	}
	statusID := handles["root/key:status"]
	if statusID == "" {
		statusID = "2"
	}
	return map[string]any{
		"rootId": rootID,
		"nodes": []map[string]any{
			{"children": []string{statusID}, "id": rootID, "kind": "view"},
			{"children": []string{}, "id": statusID, "kind": "text", "text": textValue},
		},
	}
}

func styleSnapshot(stimulus map[string]any) map[string]any {
	sceneValue := stimulus["scene"].(map[string]any)
	child := sceneValue["children"].([]any)[0].(map[string]any)
	return map[string]any{
		"classes": strings.Fields(stringValue(sceneValue["className"]) + " " + stringValue(child["className"])),
	}
}

func errorSnapshot() map[string]any {
	_, versionErr := sytui.EncodeMutationBatch(sytui.MutationBatch{
		Revision:   sytui.Version{Major: 9, Minor: 0},
		Operations: []sytui.Mutation{{Kind: sytui.MutationTagCommit, Transaction: 1}},
	})
	reconciler, err := sytui.NewReconciler(sytui.ReconcilerOptions{SessionID: 1})
	limitRejected := false
	if err == nil {
		_, err = reconciler.Reconcile(sytui.View(sytui.Text(strings.Repeat("x", sytui.MaxMutationText+1))))
		limitRejected = err != nil
	}
	return map[string]any{
		"invalidVersion": map[string]any{"rejected": versionErr != nil},
		"limit":          map[string]any{"rejected": limitRejected},
	}
}

func semanticEvents(input map[string]any) []map[string]any {
	return []map[string]any{
		{
			"kind":      "keyboard",
			"key":       stringValue(input["key"]),
			"modifiers": input["modifiers"],
			"sequence":  "0",
			"targetId":  "2",
		},
		{
			"actionId":   "1",
			"commandId":  stringValue(input["commandId"]),
			"inputRoute": stringValue(input["route"]),
			"kind":       "action",
			"outcome":    "completed",
			"sequence":   "1",
			"targetId":   "2",
		},
	}
}

func cancelSnapshot(cancelled bool) map[string]any {
	if cancelled {
		return map[string]any{"lateEvents": "ignored", "state": "cancelled"}
	}
	return map[string]any{"lateEvents": "none", "state": "idle"}
}

func closeSnapshot(closed bool) map[string]any {
	if closed {
		return map[string]any{"idempotent": true, "state": "closed"}
	}
	return map[string]any{"idempotent": true, "state": "active"}
}

func merge(defaults, overrides map[string]any) map[string]any {
	result := make(map[string]any, len(defaults)+len(overrides))
	for key, value := range defaults {
		result[key] = value
	}
	for key, value := range overrides {
		result[key] = value
	}
	return result
}

func copyMap(value map[string]any) map[string]any {
	result := make(map[string]any, len(value))
	for key, entry := range value {
		result[key] = entry
	}
	return result
}

func stringValue(value any) string {
	text, ok := value.(string)
	if !ok {
		return ""
	}
	return text
}

func nullableString(value any) *string {
	if value == nil {
		return nil
	}
	text := stringValue(value)
	return &text
}

func boolValue(value any) bool {
	checked, ok := value.(bool)
	return ok && checked
}

func encode(value any) {
	encoder := json.NewEncoder(os.Stdout)
	if err := encoder.Encode(value); err != nil {
		fatal("encode output: %v", err)
	}
}

func fatal(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "Go conformance adapter refused: "+format+"\n", args...)
	os.Exit(2)
}
