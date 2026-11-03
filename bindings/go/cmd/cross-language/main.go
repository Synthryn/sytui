package main

import (
	"context"
	"encoding/binary"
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
		callbackEvents := make([]sytui.Event, 0, 2)
		if _, err := reconciler.RegisterCallback("root/key:status", func(event sytui.Event) {
			callbackEvents = append(callbackEvents, event)
		}); err != nil {
			fatal("register callback for %s: %v", fixtureID, err)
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
		statusHandle := result.Handles["root/key:status"]
		callbacks := reconciler.Callbacks()
		nativeBeforeInput, err := session.Snapshot()
		if err != nil {
			fatal("snapshot before input for %s: %v", fixtureID, err)
		}
		nativeFocused, err := session.DispatchFocus(statusHandle.Node, statusHandle.Generation, true)
		if err != nil {
			fatal("focus input for %s: %v", fixtureID, err)
		}
		inputStimulus := stimulus["input"].(map[string]any)
		nativeAfterInput, err := session.DispatchKey(stringValue(inputStimulus["key"]), stringSlice(inputStimulus["modifiers"]))
		if err != nil {
			fatal("dispatch input for %s: %v", fixtureID, err)
		}
		if nativeAfterInput.Input == nil {
			fatal("Rust input snapshot omitted input for %s", fixtureID)
		}
		if _, err := reconciler.DispatchInput(context.Background(), eventBatch(statusHandle, 1, stringValue(inputStimulus["commandId"]))); err != nil {
			fatal("invoke Go callback for %s: %v", fixtureID, err)
		}
		if len(callbackEvents) != 2 {
			fatal("Go callback registry invoked %d events for %s", len(callbackEvents), fixtureID)
		}
		events := nativeEventSnapshot(nativeAfterInput.Events)
		if boolValue(stimulus["cancel"]) {
			if !reconciler.UnregisterCallback("root/key:status") {
				fatal("cancel callback for %s", fixtureID)
			}
		}
		late, err := callbacks.Enqueue(eventBatch(statusHandle, 1, stringValue(stimulus["input"].(map[string]any)["commandId"])))
		if err != nil {
			fatal("enqueue late input for %s: %v", fixtureID, err)
		}
		cancelled := late.Ignored > 0
		cancel := map[string]any{
			"lateEvents": map[bool]string{true: "ignored", false: "accepted"}[cancelled],
			"state":      map[bool]string{true: "cancelled", false: "active"}[cancelled],
		}
		if err := session.Close(); err != nil {
			fatal("close %s: %v", fixtureID, err)
		}
		firstClosed := callbacks.Closed()
		if err := session.Close(); err != nil {
			fatal("repeat close %s: %v", fixtureID, err)
		}
		close := map[string]any{"idempotent": firstClosed == callbacks.Closed(), "state": "open"}
		if callbacks.Closed() {
			close["state"] = "closed"
		}
		_ = runtimeOwner.Close()
		outputs = append(outputs, map[string]any{
			"fixtureId": fixtureID,
			"wire": map[string]any{
				"mutationHexes": mutationHexes,
			},
			"scene": nativeBeforeInput.Scene,
			"mutation": map[string]any{
				"accepted":    true,
				"transaction": fmt.Sprintf("%d", commit.Transaction),
			},
			"style":            nativeBeforeInput.Style,
			"focus":            nativeFocused.Focus,
			"input":            nativeAfterInput.Input,
			"unsupported":      map[string]any{},
			"events":           events,
			"cancel":           cancel,
			"close":            close,
			"error":            errorSnapshot(stimulus),
			"semanticSnapshot": nativeFocused.SemanticSnapshot,
			"version":          wireVersion(),
			"limits": map[string]any{
				"maxBatchBytes":      sytui.NativeWireMaxBatchBytes,
				"maxDiagnosticBytes": sytui.NativeWireMaxDiagnosticBytes,
				"maxEventBytes":      sytui.NativeWireMaxEventBytes,
				"maxMediaBatchBytes": sytui.NativeWireMaxMediaBatchBytes,
				"maxMediaBytes":      sytui.NativeWireMaxMediaBytes,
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
	return sytui.Node{
		Kind:         sytui.KindView,
		Key:          stringValue(sceneValue["key"]),
		StyleClasses: stringValue(sceneValue["className"]),
		Children: []sytui.Node{{
			Kind:         sytui.KindText,
			Key:          stringValue(child["key"]),
			Text:         textValue,
			StyleClasses: stringValue(child["className"]),
			Styles: map[string]sytui.PropertyValue{
				"focusable": {Kind: sytui.PropertyValueBool, Bool: true},
			},
			Properties: map[string]sytui.PropertyValue{
				"actionId":      {Kind: sytui.PropertyValueText, Text: "1"},
				"commandId":     {Kind: sytui.PropertyValueText, Text: stringValue(stimulus["input"].(map[string]any)["commandId"])},
				"inputKey":      {Kind: sytui.PropertyValueText, Text: stringValue(stimulus["input"].(map[string]any)["key"])},
				"inputRoute":    {Kind: sytui.PropertyValueText, Text: stringValue(stimulus["input"].(map[string]any)["route"])},
				"semanticName":  {Kind: sytui.PropertyValueText, Text: textValue},
				"semanticRole":  {Kind: sytui.PropertyValueText, Text: stringValue(child["semanticRole"])},
				"semanticValue": {Kind: sytui.PropertyValueText, Text: textValue},
			},
		}},
	}
}

func styleSnapshot(reconciliations []sytui.ReconcileResult) map[string]any {
	classes := make([]string, 0)
	for _, reconciliation := range reconciliations {
		for _, operation := range reconciliation.Batch.Operations {
			if operation.Kind != sytui.MutationTagSetStyleClasses {
				continue
			}
			classes = append(classes, strings.Fields(operation.StyleClasses)...)
		}
	}
	return map[string]any{"classes": classes}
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

func eventBatch(handle sytui.Handle, token uint64, command string) []byte {
	key := targetedKeyEvent(handle, token, 1)
	body := append([]byte(nil), key[sytui.EventHeaderBytes:]...)
	body = append(body, sytui.EventTagCommand)
	body = appendU64(body, 2)
	body = append(body, sytui.OptionPresent)
	body = appendU64(body, handle.Session)
	body = appendU64(body, handle.Node)
	body = appendU64(body, handle.Generation)
	body = appendU64(body, token)
	body = appendText(body, command)
	body = append(body, 0)
	result := []byte{sytui.EventMagic[0], sytui.EventMagic[1], sytui.EventMagic[2], sytui.EventMagic[3]}
	result = appendU16(result, sytui.NativeProtocolVersion.Major)
	result = appendU16(result, sytui.NativeProtocolVersion.Minor)
	result = appendU16(result, 2)
	return append(result, body...)
}

func targetedKeyEvent(handle sytui.Handle, token, sequence uint64) []byte {
	result := []byte{sytui.EventMagic[0], sytui.EventMagic[1], sytui.EventMagic[2], sytui.EventMagic[3]}
	result = appendU16(result, sytui.NativeProtocolVersion.Major)
	result = appendU16(result, sytui.NativeProtocolVersion.Minor)
	result = appendU16(result, 1)
	result = append(result, sytui.EventTagKey)
	result = appendU64(result, sequence)
	result = append(result, sytui.OptionPresent)
	result = appendU64(result, handle.Session)
	result = appendU64(result, handle.Node)
	result = appendU64(result, handle.Generation)
	result = append(result, sytui.OptionPresent)
	result = appendU64(result, token)
	result = appendText(result, "Enter")
	result = append(result, sytui.OptionAbsent)
	result = appendU16(result, 0)
	result = append(result, 0)
	return result
}

func appendU16(bytes []byte, value uint16) []byte {
	var encoded [2]byte
	binary.LittleEndian.PutUint16(encoded[:], value)
	return append(bytes, encoded[:]...)
}

func appendU64(bytes []byte, value uint64) []byte {
	var encoded [8]byte
	binary.LittleEndian.PutUint64(encoded[:], value)
	return append(bytes, encoded[:]...)
}

func appendText(bytes []byte, value string) []byte {
	bytes = appendU32(bytes, uint32(len(value)))
	return append(bytes, value...)
}

func appendU32(bytes []byte, value uint32) []byte {
	var encoded [4]byte
	binary.LittleEndian.PutUint32(encoded[:], value)
	return append(bytes, encoded[:]...)
}

func stringSlice(value any) []string {
	values, ok := value.([]any)
	if !ok {
		fatal("expected a string array")
	}
	result := make([]string, 0, len(values))
	for _, raw := range values {
		text, ok := raw.(string)
		if !ok {
			fatal("expected a string array")
		}
		result = append(result, text)
	}
	return result
}

func nativeEventSnapshot(events []sytui.EventSnapshot) []map[string]any {
	snapshot := make([]map[string]any, 0, len(events))
	for _, event := range events {
		targetID := event.TargetID
		if targetID == "" {
			targetID = "0"
		}
		switch event.Kind {
		case "keyboard":
			snapshot = append(snapshot, map[string]any{
				"kind": "keyboard", "key": event.Key, "modifiers": event.Modifiers,
				"sequence": event.Sequence, "targetId": targetID,
			})
		case "action":
			snapshot = append(snapshot, map[string]any{
				"actionId": event.ActionID, "commandId": event.CommandID,
				"inputRoute": event.InputRoute, "kind": "action", "outcome": event.Outcome,
				"sequence": event.Sequence, "targetId": targetID,
			})
		}
	}
	return snapshot
}

func eventSnapshot(events []sytui.Event) []map[string]any {
	snapshot := make([]map[string]any, 0, len(events))
	for _, event := range events {
		targetID := "0"
		if event.Target != nil {
			targetID = fmt.Sprintf("%d", event.Target.Node)
		}
		switch event.Kind {
		case sytui.EventKey:
			snapshot = append(snapshot, map[string]any{
				"kind": "keyboard", "key": event.Key, "modifiers": modifierNames(event.Modifiers),
				"sequence": fmt.Sprintf("%d", event.Sequence), "targetId": targetID,
			})
		case sytui.EventCommand:
			outcome := string(event.Outcome)
			if outcome == "accepted" {
				outcome = "completed"
			}
			snapshot = append(snapshot, map[string]any{
				"actionId": fmt.Sprintf("%d", event.Token), "commandId": event.Command,
				"inputRoute": "keyboard", "kind": "action", "outcome": outcome,
				"sequence": fmt.Sprintf("%d", event.Sequence), "targetId": targetID,
			})
		}
	}
	return snapshot
}

func modifierNames(bits uint16) []string {
	modifiers := make([]string, 0, 6)
	for _, modifier := range []struct {
		bit  uint16
		name string
	}{{1, "shift"}, {2, "alt"}, {4, "control"}, {8, "meta"}, {16, "super"}, {32, "hyper"}} {
		bit, name := modifier.bit, modifier.name
		if bits&bit != 0 {
			modifiers = append(modifiers, name)
		}
	}
	return modifiers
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
	_, limitErr := sytui.EncodeMutationBatch(sytui.MutationBatch{
		Revision:   sytui.NativeProtocolVersion,
		Operations: limitOperations(numberValue(stimulus["limit"].(map[string]any)["maxRecords"])),
	})
	limitRejected := limitErr != nil
	return map[string]any{
		"invalidVersion": map[string]any{"rejected": versionErr != nil},
		"limit":          map[string]any{"rejected": limitRejected},
	}
}

func limitOperations(maxRecords float64) []sytui.Mutation {
	if maxRecords < 1 || maxRecords != float64(int(maxRecords)) {
		fatal("Go limit probe received an invalid record count")
	}
	count := int(maxRecords)
	operations := make([]sytui.Mutation, 0, count)
	for index := 0; index < count-1; index++ {
		operations = append(operations, sytui.Mutation{
			Kind:   sytui.MutationTagCreateRoot,
			Handle: sytui.Handle{Session: 1, Node: uint64(index + 1), Generation: 1},
		})
	}
	operations = append(operations, sytui.Mutation{Kind: sytui.MutationTagCommit, Transaction: 1})
	return operations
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
