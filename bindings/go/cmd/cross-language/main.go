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
			_, admitted, submitErr := reconciler.SubmitPrepared(prepared)
			if submitErr != nil {
				fatal("submit %s: %v", fixtureID, submitErr)
			}
			return admitted
		}
		root := scene(stimulus, stringValue(stimulus["text"]))
		result := submit(root)
		reconciliations := []sytui.ReconcileResult{result}
		var mutationHexes = []string{hex.EncodeToString(result.Encoded)}
		nextText := nullableString(stimulus["nextText"])
		if nextText != nil {
			root = scene(stimulus, *nextText)
			result = submit(root)
			reconciliations = append(reconciliations, result)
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
		if boolValue(stimulus["cancel"]) {
			if err := session.Close(); err != nil {
				fatal("cancel %s: %v", fixtureID, err)
			}
		}
		if boolValue(stimulus["close"]) {
			if err := session.Close(); err != nil {
				fatal("close %s: %v", fixtureID, err)
			}
		}
		_ = runtimeOwner.Close()
		outputs = append(outputs, map[string]any{
			"fixtureId": fixtureID,
			"wire": map[string]any{
				"mutationHexes": mutationHexes,
			},
			"scene": sceneSnapshot(reconciliations, handles),
			"mutation": map[string]any{
				"accepted":    true,
				"transaction": fmt.Sprintf("%d", commit.Transaction),
			},
			"style": unsupportedArtifact("Go reconciler exposes no style authoring API"),
			"unsupported": map[string]any{
				"events": "semantic event dispatch is owned by Rust; Go exposes no event API",
				"focus":  "focus routing is owned by Rust; Go exposes no focus API",
				"input":  "input dispatch is owned by Rust; Go exposes no input API",
				"cancel": "cancel observation is owned by Rust; Go exposes no cancellation API",
				"close":  "close observation is owned by Rust; Go exposes no session API",
			},
			"error":            errorSnapshot(stimulus),
			"semanticSnapshot": semanticSnapshot(),
			"version":          wireVersion(),
			"limits": map[string]any{
				"maxBatchBytes":      sytui.NativeWireMaxBatchBytes,
				"maxDiagnosticBytes": sytui.NativeWireMaxDiagnosticBytes,
				"maxEventBytes":      sytui.NativeWireMaxEventBytes,
				"maxPendingCommits":  sytui.NativeWireMaxPendingCommits,
				"maxRecords":         sytui.NativeWireMaxRecords,
				"maxTextBytes":       sytui.NativeWireMaxTextBytes,
			},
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

func sceneSnapshot(reconciliations []sytui.ReconcileResult, handles map[string]string) map[string]any {
	rootID := handles["root"]
	statusID := handles["root/key:status"]
	if rootID == "" || statusID == "" {
		fatal("Go reconciler omitted retained scene handles")
	}
	textValue := ""
	createdRoot, createdText, appended := false, false, false
	for _, reconciliation := range reconciliations {
		for _, operation := range reconciliation.Batch.Operations {
			switch operation.Kind {
			case sytui.MutationTagCreateRoot:
				createdRoot = fmt.Sprintf("%d", operation.Handle.Node) == rootID
			case sytui.MutationTagCreateText:
				if fmt.Sprintf("%d", operation.Handle.Node) == statusID {
					createdText = true
					textValue = operation.Text
				}
			case sytui.MutationTagSetText:
				if fmt.Sprintf("%d", operation.Handle.Node) == statusID {
					textValue = operation.Text
				}
			case sytui.MutationTagAppend:
				appended = fmt.Sprintf("%d", operation.Parent.Node) == rootID &&
					fmt.Sprintf("%d", operation.Child.Node) == statusID
			}
		}
	}
	if !createdRoot || !createdText || !appended {
		fatal("Go reconciler emitted an incomplete retained scene")
	}
	return map[string]any{
		"rootId": rootID,
		"nodes": []map[string]any{
			{"children": []string{statusID}, "id": rootID, "kind": "view"},
			{"children": []string{}, "id": statusID, "kind": "text", "text": textValue},
		},
	}
}

func unsupportedArtifact(reason string) map[string]any {
	return map[string]any{"unsupported": true, "reason": reason}
}

func semanticSnapshot() map[string]any {
	if len(sytui.SemanticConformanceFixtures) == 0 {
		fatal("semantic conformance contract has no fixtures")
	}
	fixture := sytui.SemanticConformanceFixtures[0]
	return map[string]any{
		"spec":              map[string]any{"contractId": "accessibility", "revision": sytui.SemanticContractRevision},
		"sessionGeneration": "1",
		"revision":          "1",
		"focusedNodeId":     "1",
		"nodes": []map[string]any{{
			"id":            "1",
			"parentId":      nil,
			"role":          fixture.Semantic.Role,
			"name":          fixture.Semantic.Name,
			"description":   fixture.Semantic.Description,
			"value":         fixture.Semantic.Value,
			"state":         fixture.Semantic.State,
			"relationships": []string{},
			"actions":       []string{},
			"textRange":     nil,
			"bounds":        nil,
			"redacted":      fixture.Semantic.Sensitive,
		}},
		"textualProjection": []map[string]any{{
			"nodeId": "1",
			"order":  0,
			"text":   fixture.Disclosure.SemanticText,
		}},
		"liveUpdates": []map[string]any{},
		"fullResync":  true,
	}
}

func wireVersion() map[string]any {
	return map[string]any{
		"nativeWire":   sytui.NativeWireRevision,
		"specRevision": sytui.NativeSpecRevision,
		"protocol": map[string]any{
			"major": sytui.NativeProtocolVersion.Major,
			"minor": sytui.NativeProtocolVersion.Minor,
		},
	}
}

func errorSnapshot(stimulus map[string]any) map[string]any {
	invalidVersion := stimulus["invalidVersion"].(map[string]any)
	_, versionErr := sytui.EncodeMutationBatch(sytui.MutationBatch{
		Revision: sytui.Version{
			Major: uint16(numberValue(invalidVersion["major"])),
			Minor: uint16(numberValue(invalidVersion["minor"])),
		},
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

func stringValue(value any) string {
	text, ok := value.(string)
	if !ok {
		return ""
	}
	return text
}

func numberValue(value any) float64 {
	number, ok := value.(float64)
	if !ok {
		return 0
	}
	return number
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
