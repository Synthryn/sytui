//go:build cgo

package sytui

import (
	"errors"
	"testing"
)

func putNativeU64(bytes []byte, value uint64) {
	for index := 0; index < 8; index++ {
		bytes[index] = byte(value >> (8 * index))
	}
}

func sceneBatch(sessionID uint64) []byte {
	bytes := make([]byte, 151)
	copy(bytes, []byte{'S', 'Y', 'T', 'M'})
	bytes[4], bytes[5] = 0, 0
	bytes[6], bytes[7] = 4, 0
	bytes[8], bytes[9] = 4, 0
	bytes[10] = 1
	putNativeU64(bytes[11:], sessionID)
	putNativeU64(bytes[19:], 1)
	putNativeU64(bytes[27:], 1)
	bytes[35] = 3
	putNativeU64(bytes[36:], sessionID)
	putNativeU64(bytes[44:], 2)
	putNativeU64(bytes[52:], 1)
	putNativeU64(bytes[60:], sessionID)
	putNativeU64(bytes[68:], 1)
	putNativeU64(bytes[76:], 1)
	putNativeU64(bytes[84:], 5)
	copy(bytes[88:], []byte("ready"))
	bytes[93] = 5
	putNativeU64(bytes[94:], sessionID)
	putNativeU64(bytes[102:], 1)
	putNativeU64(bytes[110:], 1)
	putNativeU64(bytes[118:], sessionID)
	putNativeU64(bytes[126:], 2)
	putNativeU64(bytes[134:], 1)
	bytes[142] = 7
	putNativeU64(bytes[143:], 1)
	return bytes
}

func TestNativeSessionBatchesAndCopiesDrains(t *testing.T) {
	runtimeOwner, err := NewRuntime()
	if err != nil {
		t.Fatalf("new runtime: %v", err)
	}
	session, err := runtimeOwner.OpenSession(80, 24)
	if err != nil {
		t.Fatalf("open session: %v", err)
	}
	sessionID, err := session.SessionID()
	if err != nil || sessionID == 0 {
		t.Fatalf("session ID = %d, %v", sessionID, err)
	}
	receipt, err := session.Submit(sceneBatch(sessionID))
	if err != nil {
		t.Fatalf("submit scene: %v", err)
	}
	if !receipt.Accepted || receipt.Transaction != 1 {
		t.Fatalf("unexpected receipt: %+v", receipt)
	}
	events, err := session.DrainEvents(1)
	if err != nil || len(events) != 1 || events[0].Transaction != 1 {
		t.Fatalf("drain events = %+v, %v", events, err)
	}
	output, err := session.DrainOutput()
	if err != nil || len(output.Bytes) == 0 || output.Transaction != 1 {
		t.Fatalf("drain output = %+v, %v", output, err)
	}
	if err := session.Close(); err != nil {
		t.Fatalf("close session: %v", err)
	}
	if err := session.Close(); err != nil {
		t.Fatalf("second close session: %v", err)
	}
	if _, err := session.SessionID(); !errors.Is(err, ErrClosed) {
		t.Fatalf("session ID after close = %v", err)
	}
	if err := runtimeOwner.Close(); err != nil {
		t.Fatalf("close runtime: %v", err)
	}
}

func TestNativeVersionHandshakeFailsClosed(t *testing.T) {
	if _, err := NewRuntime(Version{Major: ABIMajor + 1, Minor: ABIMinor}); err == nil {
		t.Fatal("incompatible ABI version was accepted")
	}
	for _, minor := range []uint16{0, 1, 2} {
		if _, err := NewRuntime(Version{Major: ABIMajor, Minor: minor}); err == nil {
			t.Fatalf("retired ABI minor %d was accepted", minor)
		}
	}
}

func TestNativeAuthoritySnapshotRoutesFocusInputAndSemantics(t *testing.T) {
	runtimeOwner, err := NewRuntime()
	if err != nil {
		t.Fatalf("new runtime: %v", err)
	}
	session, err := runtimeOwner.OpenSession(80, 24)
	if err != nil {
		t.Fatalf("open session: %v", err)
	}
	reconciler, err := NewReconcilerForSession(session)
	if err != nil {
		t.Fatalf("new reconciler: %v", err)
	}
	if _, err := reconciler.RegisterCallback("root/key:status", func(Event) {}); err != nil {
		t.Fatalf("register callback: %v", err)
	}
	_, submitted, err := reconciler.Submit(Node{
		Kind:         KindView,
		StyleClasses: "col gap-1",
		Children: []Node{{
			Kind:         KindText,
			Key:          "status",
			Text:         "ready",
			StyleClasses: "fg-text bg-canvas",
			Styles: map[string]PropertyValue{
				"focusable": {Kind: PropertyValueBool, Bool: true},
			},
			Properties: map[string]PropertyValue{
				"actionId":      {Kind: PropertyValueText, Text: "1"},
				"commandId":     {Kind: PropertyValueText, Text: "shell.activate"},
				"inputKey":      {Kind: PropertyValueText, Text: "Enter"},
				"inputRoute":    {Kind: PropertyValueText, Text: "keyboard"},
				"semanticName":  {Kind: PropertyValueText, Text: "ready"},
				"semanticRole":  {Kind: PropertyValueText, Text: "button"},
				"semanticValue": {Kind: PropertyValueText, Text: "ready"},
			},
		}},
	})
	if err != nil {
		t.Fatalf("submit scene: %v", err)
	}
	snapshot, err := session.Snapshot()
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	if snapshot.SemanticSnapshot.Spec != (SemanticSpec{ContractID: "accessibility", Revision: "0.5"}) {
		t.Fatalf("semantic snapshot identity = %+v", snapshot.SemanticSnapshot.Spec)
	}
	if snapshot.Focus.FocusedNodeID != nil {
		t.Fatalf("focus snapshot = %+v", snapshot.Focus)
	}
	if len(snapshot.SemanticSnapshot.Nodes) != 1 || snapshot.SemanticSnapshot.Nodes[0].Role != "button" {
		t.Fatalf("semantic snapshot = %+v", snapshot.SemanticSnapshot)
	}
	focusedTarget := submitted.Handles["root/key:status"]
	focused, err := session.DispatchFocus(focusedTarget.Node, focusedTarget.Generation, true)
	if err != nil {
		t.Fatalf("dispatch focus: %v", err)
	}
	if focused.Focus.FocusedNodeID == nil || *focused.Focus.FocusedNodeID != "2" ||
		focused.SemanticSnapshot.FocusedNodeID == nil || *focused.SemanticSnapshot.FocusedNodeID != "2" {
		t.Fatalf("focused snapshot = %+v", focused)
	}
	dispatched, err := session.DispatchKey("Enter", nil)
	if err != nil {
		t.Fatalf("dispatch key: %v", err)
	}
	if dispatched.Input == nil || dispatched.Input.Outcome != "completed" {
		t.Fatalf("input snapshot = %+v", dispatched.Input)
	}
	if len(dispatched.Events) != 2 || dispatched.Events[1].Kind != "action" {
		t.Fatalf("event snapshot = %+v", dispatched.Events)
	}
	ctrl, err := session.DispatchKey("Enter", []string{"ctrl"})
	if err != nil {
		t.Fatalf("dispatch ctrl key: %v", err)
	}
	if ctrl.Input == nil || len(ctrl.Input.Modifiers) != 1 || ctrl.Input.Modifiers[0] != "ctrl" {
		t.Fatalf("ctrl input snapshot = %+v", ctrl.Input)
	}
	if len(ctrl.Events) != 2 || ctrl.Events[0].Sequence != "4" || ctrl.Events[1].Sequence != "5" {
		t.Fatalf("persistent dispatcher sequences = %+v", ctrl.Events)
	}
	if err := session.Close(); err != nil {
		t.Fatalf("close session: %v", err)
	}
	if err := runtimeOwner.Close(); err != nil {
		t.Fatalf("close runtime: %v", err)
	}
}
