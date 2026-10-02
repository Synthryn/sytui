package sytui

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
)

func TestReconcilerMatchesSharedMutationFixture(t *testing.T) {
	encoded, err := EncodeMutations([]Mutation{{Kind: MutationTagCommit, Transaction: 1}})
	if err != nil {
		t.Fatalf("encode commit: %v", err)
	}
	fixture := readNativeWireFixture(t)
	foundMutation := false
	foundEvent := false
	foundExtendedEvent := false
	foundCustomPaint := false
	foundStyleParameter := false
	foundStyleClasses := false
	for _, vector := range fixture.Compatibility.Vectors {
		if vector.ID == "mutation-commit" {
			want, err := hex.DecodeString(vector.Hex)
			if err != nil {
				t.Fatalf("decode fixture: %v", err)
			}
			if string(encoded) != string(want) {
				t.Fatalf("mutation fixture mismatch: got %x want %x", encoded, want)
			}
			foundMutation = true
		}
		if vector.ID == "mutation-custom-paint" {
			want, err := hex.DecodeString(vector.Hex)
			if err != nil {
				t.Fatalf("decode custom-paint fixture: %v", err)
			}
			got, err := EncodeMutations([]Mutation{
				{Kind: MutationTagSetCustomPaint, Handle: Handle{Session: 1, Node: 2, Generation: 1}, CustomPaint: ptrCustomPaint(customPaintValue())},
				{Kind: MutationTagCommit, Transaction: 1},
			})
			if err != nil || string(got) != string(want) {
				t.Fatalf("custom-paint fixture mismatch: got %x err=%v want %x", got, err, want)
			}
			foundCustomPaint = true
		}
		if vector.ID == "mutation-style-classes" {
			want, err := hex.DecodeString(vector.Hex)
			if err != nil {
				t.Fatalf("decode style-classes fixture: %v", err)
			}
			got, err := EncodeMutations([]Mutation{
				{Kind: MutationTagSetStyleClasses, Handle: Handle{Session: 1, Node: 2, Generation: 1}, StyleClasses: "row gap-2"},
				{Kind: MutationTagCommit, Transaction: 1},
			})
			if err != nil || string(got) != string(want) {
				t.Fatalf("style-classes fixture mismatch: got %x err=%v want %x", got, err, want)
			}
			foundStyleClasses = true
		}
		if vector.ID == "mutation-style-parameter" {
			want, err := hex.DecodeString(vector.Hex)
			if err != nil {
				t.Fatalf("decode style-parameter fixture: %v", err)
			}
			got, err := EncodeMutations([]Mutation{
				{Kind: MutationTagSetStyleParameter, Parameter: StyleParameterID{Program: 1, SlotOwner: 2}, Value: StyleParameterValue{Kind: StyleParameterValueColor, Red: 1, Green: 2, Blue: 3, Alpha: 255}},
				{Kind: MutationTagCommit, Transaction: 1},
			})
			if err != nil || string(got) != string(want) {
				t.Fatalf("style-parameter fixture mismatch: got %x err=%v want %x", got, err, want)
			}
			foundStyleParameter = true
		}
		if vector.ID == "event-resize" {
			encodedEvent, err := hex.DecodeString(vector.Hex)
			if err != nil {
				t.Fatalf("decode event fixture: %v", err)
			}
			batch, err := DecodeEventBatch(encodedEvent)
			if err != nil || len(batch.Events) != 1 || batch.Events[0].Kind != EventResize {
				t.Fatalf("event fixture decode = %+v, %v", batch, err)
			}
			foundEvent = true
		}
		if vector.ID == "event-key-super-hyper" {
			encodedEvent, err := hex.DecodeString(vector.Hex)
			if err != nil {
				t.Fatalf("decode extended event fixture: %v", err)
			}
			batch, err := DecodeEventBatch(encodedEvent)
			if err != nil || len(batch.Events) != 1 || batch.Events[0].Kind != EventKey {
				t.Fatalf("extended event fixture decode = %+v, %v", batch, err)
			}
			if batch.Events[0].Modifiers != (ModifierSuper | ModifierHyper) {
				t.Fatalf("extended event modifiers = %#x", batch.Events[0].Modifiers)
			}
			foundExtendedEvent = true
		}
	}
	if !foundMutation || !foundEvent || !foundExtendedEvent || !foundCustomPaint || !foundStyleClasses || !foundStyleParameter {
		t.Fatalf("shared native wire fixture missing vectors: mutation=%t event=%t extended-event=%t custom-paint=%t style-classes=%t style-parameter=%t", foundMutation, foundEvent, foundExtendedEvent, foundCustomPaint, foundStyleClasses, foundStyleParameter)
	}
}

func TestReconcilerEmitsAndRemovesStyleClasses(t *testing.T) {
	reconciler, err := NewReconciler(ReconcilerOptions{SessionID: 6})
	if err != nil {
		t.Fatalf("new reconciler: %v", err)
	}
	first, err := reconciler.Reconcile(Node{
		Kind:         KindView,
		StyleClasses: "col gap-1",
		Children:     []Node{{Kind: KindText, Key: "status", Text: "ready", StyleClasses: "fg-text bg-canvas"}},
	})
	if err != nil {
		t.Fatalf("style-class reconcile: %v", err)
	}
	if countMutations(first.Batch.Operations, MutationTagSetStyleClasses) != 2 {
		t.Fatalf("style-class create operations = %+v", first.Batch.Operations)
	}
	second, err := reconciler.Reconcile(Node{
		Kind:     KindView,
		Children: []Node{{Kind: KindText, Key: "status", Text: "updated"}},
	})
	if err != nil {
		t.Fatalf("style-class removal reconcile: %v", err)
	}
	styleOperations := mutationsOfKind(second.Batch.Operations, MutationTagSetStyleClasses)
	if len(styleOperations) != 2 || styleOperations[0].StyleClasses != "" || styleOperations[1].StyleClasses != "" {
		t.Fatalf("style-class removal operations = %+v", styleOperations)
	}
}

func TestReconcilerRemovesClearedAuthoredValues(t *testing.T) {
	reconciler, err := NewReconciler(ReconcilerOptions{SessionID: 8})
	if err != nil {
		t.Fatalf("new reconciler: %v", err)
	}
	identity := "root/key:target"
	values := Node{
		Kind: KindView,
		Key:  "target",
		Properties: map[string]PropertyValue{
			"ariaLabel":    {Kind: PropertyValueText, Text: "Continue"},
			"semanticRole": {Kind: PropertyValueText, Text: "button"},
			"title":        {Kind: PropertyValueText, Text: "Submit"},
		},
		Styles: map[string]PropertyValue{
			"background": {Kind: PropertyValueText, Text: "blue"},
			"color":      {Kind: PropertyValueText, Text: "white"},
			"fontWeight": {Kind: PropertyValueText, Text: "bold"},
		},
	}
	first, err := reconciler.Reconcile(View(values))
	if err != nil {
		t.Fatalf("first reconcile: %v", err)
	}
	initialHandle := first.Handles[identity]
	unchanged, err := reconciler.Reconcile(View(values))
	if err != nil {
		t.Fatalf("unchanged reconcile: %v", err)
	}
	if unchanged.Handles[identity] != initialHandle || hasMutation(unchanged.Batch.Operations, MutationTagRemoveProperty) || hasMutation(unchanged.Batch.Operations, MutationTagRemoveStyle) {
		t.Fatalf("unchanged node emitted removals or changed identity: %+v", unchanged.Batch.Operations)
	}

	values.Properties = map[string]PropertyValue{"title": {Kind: PropertyValueText, Text: "Submit"}}
	values.Styles = map[string]PropertyValue{"color": {Kind: PropertyValueText, Text: "white"}}
	partial, err := reconciler.Reconcile(View(values))
	if err != nil {
		t.Fatalf("partial reconcile: %v", err)
	}
	if partial.Handles[identity] != initialHandle {
		t.Fatalf("partial update changed handle: %+v", partial.Handles[identity])
	}
	removedStyles := mutationsOfKind(partial.Batch.Operations, MutationTagRemoveStyle)
	if len(removedStyles) != 2 || removedStyles[0].Name != "background" || removedStyles[1].Name != "fontWeight" {
		t.Fatalf("removed styles = %+v", removedStyles)
	}
	removedProperties := mutationsOfKind(partial.Batch.Operations, MutationTagRemoveProperty)
	if len(removedProperties) != 2 || removedProperties[0].Name != "ariaLabel" || removedProperties[1].Name != "semanticRole" {
		t.Fatalf("removed properties = %+v", removedProperties)
	}
	for _, operation := range append(removedStyles, removedProperties...) {
		if operation.Handle != initialHandle {
			t.Fatalf("removal targeted %+v, want retained handle %+v", operation.Handle, initialHandle)
		}
	}
	if !hasPropertyValue(partial.Batch.Operations, MutationTagSetProperty, "title") || !hasPropertyValue(partial.Batch.Operations, MutationTagSetStyle, "color") {
		t.Fatalf("partial update did not retain remaining values: %+v", partial.Batch.Operations)
	}

	values.Properties = map[string]PropertyValue{}
	values.Styles = nil
	cleared, err := reconciler.Reconcile(View(values))
	if err != nil {
		t.Fatalf("clear reconcile: %v", err)
	}
	if cleared.Handles[identity] != initialHandle || !hasPropertyValue(cleared.Batch.Operations, MutationTagRemoveProperty, "title") || !hasPropertyValue(cleared.Batch.Operations, MutationTagRemoveStyle, "color") {
		t.Fatalf("nil/empty clear did not remove remaining values on retained handle: %+v", cleared.Batch.Operations)
	}
	repeated, err := reconciler.Reconcile(View(values))
	if err != nil {
		t.Fatalf("repeated clear reconcile: %v", err)
	}
	if len(repeated.Batch.Operations) != 1 || repeated.Batch.Operations[0].Kind != MutationTagCommit || repeated.Handles[identity] != initialHandle {
		t.Fatalf("repeated clear was not a stable commit-only update: %+v", repeated.Batch.Operations)
	}
}

func TestReconcilerDoesNotRemoveAuthoredValuesForNewOrReplacedNodes(t *testing.T) {
	reconciler, err := NewReconciler(ReconcilerOptions{SessionID: 9})
	if err != nil {
		t.Fatalf("new reconciler: %v", err)
	}
	initial := Node{
		Kind:       KindView,
		Key:        "target",
		Properties: map[string]PropertyValue{"semanticRole": {Kind: PropertyValueText, Text: "button"}},
		Styles:     map[string]PropertyValue{"background": {Kind: PropertyValueText, Text: "blue"}},
	}
	first, err := reconciler.Reconcile(View(initial))
	if err != nil {
		t.Fatalf("first reconcile: %v", err)
	}
	if hasMutation(first.Batch.Operations, MutationTagRemoveProperty) || hasMutation(first.Batch.Operations, MutationTagRemoveStyle) {
		t.Fatalf("new node emitted removals: %+v", first.Batch.Operations)
	}
	replaced, err := reconciler.Reconcile(View(KeyedText("target", "replacement")))
	if err != nil {
		t.Fatalf("replacement reconcile: %v", err)
	}
	if replaced.Handles["root/key:target"] == first.Handles["root/key:target"] || !hasMutation(replaced.Batch.Operations, MutationTagDelete) || !hasMutation(replaced.Batch.Operations, MutationTagCreateText) {
		t.Fatalf("node was not replaced: before=%+v after=%+v operations=%+v", first.Handles["root/key:target"], replaced.Handles["root/key:target"], replaced.Batch.Operations)
	}
	if hasMutation(replaced.Batch.Operations, MutationTagRemoveProperty) || hasMutation(replaced.Batch.Operations, MutationTagRemoveStyle) {
		t.Fatalf("replacement emitted authored-value removals: %+v", replaced.Batch.Operations)
	}
}

func hasPropertyValue(operations []Mutation, kind MutationKind, name string) bool {
	for _, operation := range operations {
		if operation.Kind == kind && operation.Name == name {
			return true
		}
	}
	return false
}

func TestEncodeMutationBatchGatesStyleClassesByProtocolRevision(t *testing.T) {
	_, err := EncodeMutationBatch(MutationBatch{
		Revision: Version{Major: ProtocolMajor, Minor: 2},
		Operations: []Mutation{
			{Kind: MutationTagSetStyleClasses, Handle: Handle{Session: 1, Node: 2, Generation: 1}, StyleClasses: "row"},
			{Kind: MutationTagCommit, Transaction: 1},
		},
	})
	if !errors.Is(err, ErrInvalidNode) {
		t.Fatalf("style classes on protocol 0.2 error = %v", err)
	}
	_, err = EncodeMutations([]Mutation{
		{Kind: MutationTagSetStyleClasses, Handle: Handle{Session: 1, Node: 2, Generation: 1}, StyleClasses: strings.Repeat("x", MaxMutationText+1)},
		{Kind: MutationTagCommit, Transaction: 1},
	})
	if !errors.Is(err, ErrInvalidNode) {
		t.Fatalf("oversized style classes error = %v", err)
	}
}

func TestEncodeMutationBatchGatesCustomPaintByProtocolRevision(t *testing.T) {
	operation := Mutation{Kind: MutationTagSetCustomPaint, Handle: Handle{Session: 1, Node: 2, Generation: 1}, CustomPaint: ptrCustomPaint(customPaintValue())}
	_, err := EncodeMutationBatch(MutationBatch{
		Revision:   Version{Major: ProtocolMajor, Minor: 3},
		Operations: []Mutation{operation, {Kind: MutationTagCommit, Transaction: 1}},
	})
	const wantError = "sytui: invalid node: set-custom-paint requires mutation protocol revision 0.4 or newer"
	if !errors.Is(err, ErrInvalidNode) || err == nil || err.Error() != wantError {
		t.Fatalf("custom paint on protocol 0.3 error = %v, want %q", err, wantError)
	}

	if _, err := EncodeMutationBatch(MutationBatch{
		Revision:   Version{Major: ProtocolMajor, Minor: 4},
		Operations: []Mutation{operation, {Kind: MutationTagCommit, Transaction: 1}},
	}); err != nil {
		t.Fatalf("custom paint on protocol 0.4: %v", err)
	}
}

func TestEncodeMutationOperationsElevenThroughSeventeen(t *testing.T) {
	got, err := EncodeMutationBatch(MutationBatch{
		Revision: Version{Major: ProtocolMajor, Minor: ProtocolMinor},
		Operations: []Mutation{
			{Kind: MutationTagSetProperty, Handle: Handle{Session: 1, Node: 2, Generation: 3}, Name: "enabled", Value: PropertyValue{Kind: PropertyValueBool, Bool: true}},
			{Kind: MutationTagRemoveProperty, Handle: Handle{Session: 1, Node: 2, Generation: 3}, Name: "hidden"},
			{Kind: MutationTagSetStyle, Handle: Handle{Session: 1, Node: 2, Generation: 3}, Name: "width", Value: PropertyValue{Kind: PropertyValueInteger, Integer: -4}},
			{Kind: MutationTagRemoveStyle, Handle: Handle{Session: 1, Node: 2, Generation: 3}, Name: "color"},
			{Kind: MutationTagInsertText, Handle: Handle{Session: 1, Node: 2, Generation: 3}, Offset: 2, Text: "é"},
			{Kind: MutationTagDeleteText, Handle: Handle{Session: 1, Node: 2, Generation: 3}, Offset: 3, Length: 2},
			{Kind: MutationTagSetStyleParameter, Parameter: StyleParameterID{Program: 1, SlotOwner: 2, SlotGeneration: 3, SlotIndex: 4}, Value: StyleParameterValue{Kind: StyleParameterValueColor, Red: 1, Green: 2, Blue: 3, Alpha: 255}},
			{Kind: MutationTagCommit, Transaction: 1},
		},
	})
	if err != nil {
		t.Fatalf("encode operations 11-17: %v", err)
	}
	want := "5359544d0000050008000b01000000000000000200000000000000030000000000000007000000656e61626c656400010c0100000000000000020000000000000003000000000000000600000068696464656e0d01000000000000000200000000000000030000000000000005000000776964746801fcffffffffffffff0e01000000000000000200000000000000030000000000000005000000636f6c6f720f0100000000000000020000000000000003000000000000000200000002000000c3a91001000000000000000200000000000000030000000000000003000000020000001101000000000000000200000000000000030000000400000005010203ff070100000000000000"
	if encoded := hex.EncodeToString(got); encoded != want {
		t.Fatalf("operations 11-17 bytes = %s, want %s", encoded, want)
	}
}

func TestMutationOperationsRejectInvalidValuesAndLimits(t *testing.T) {
	handle := Handle{Session: 1, Node: 2, Generation: 3}
	tests := []struct {
		name string
		op   Mutation
		rev  uint16
	}{
		{name: "empty property name", op: Mutation{Kind: MutationTagSetProperty, Handle: handle, Value: PropertyValue{Kind: PropertyValueBool}}},
		{name: "unknown property value", op: Mutation{Kind: MutationTagSetStyle, Handle: handle, Name: "width", Value: PropertyValue{Kind: 99}}},
		{name: "empty insert", op: Mutation{Kind: MutationTagInsertText, Handle: handle}},
		{name: "zero delete length", op: Mutation{Kind: MutationTagDeleteText, Handle: handle, Offset: 1}},
		{name: "zero style parameter", op: Mutation{Kind: MutationTagSetStyleParameter, Value: StyleParameterValue{Kind: StyleParameterValueBool}}},
		{name: "slot out of range", op: Mutation{Kind: MutationTagSetStyleParameter, Parameter: StyleParameterID{Program: 1, SlotOwner: 2, SlotIndex: maxStyleParameterSlots}, Value: StyleParameterValue{Kind: StyleParameterValueBool}}},
		{name: "zero fraction denominator", op: Mutation{Kind: MutationTagSetStyleParameter, Parameter: StyleParameterID{Program: 1, SlotOwner: 2}, Value: StyleParameterValue{Kind: StyleParameterValueFraction}}},
		{name: "empty enum", op: Mutation{Kind: MutationTagSetStyleParameter, Parameter: StyleParameterID{Program: 1, SlotOwner: 2}, Value: StyleParameterValue{Kind: StyleParameterValueEnum}}},
		{name: "style parameter before revision", rev: 1, op: Mutation{Kind: MutationTagSetStyleParameter, Parameter: StyleParameterID{Program: 1, SlotOwner: 2}, Value: StyleParameterValue{Kind: StyleParameterValueBool}}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			revision := uint16(ProtocolMinor)
			if test.rev != 0 {
				revision = test.rev
			}
			_, err := EncodeMutationBatch(MutationBatch{
				Revision:   Version{Major: ProtocolMajor, Minor: revision},
				Operations: []Mutation{test.op, {Kind: MutationTagCommit, Transaction: 1}},
			})
			if !errors.Is(err, ErrInvalidNode) {
				t.Fatalf("error = %v", err)
			}
		})
	}
}

func TestMutationTextBudgetIncludesTypedValues(t *testing.T) {
	_, err := EncodeMutations([]Mutation{
		{Kind: MutationTagSetProperty, Handle: Handle{Session: 1, Node: 2, Generation: 3}, Name: "x", Value: PropertyValue{Kind: PropertyValueBytes, Bytes: make([]byte, MaxMutationText)}},
		{Kind: MutationTagCommit, Transaction: 1},
	})
	if !errors.Is(err, ErrInvalidNode) {
		t.Fatalf("typed value text budget error = %v", err)
	}
}

func TestReconcilerRetainsKeyedHandlesAndEmitsCoarseReorder(t *testing.T) {
	reconciler, err := NewReconciler(ReconcilerOptions{SessionID: 7})
	if err != nil {
		t.Fatalf("new reconciler: %v", err)
	}
	first, err := reconciler.Reconcile(View(KeyedText("first", "A"), KeyedText("second", "B")))
	if err != nil {
		t.Fatalf("first reconcile: %v", err)
	}
	firstHandle := first.Handles["root/key:first"]
	secondHandle := first.Handles["root/key:second"]
	second, err := reconciler.Reconcile(View(KeyedText("second", "B"), KeyedText("first", "A")))
	if err != nil {
		t.Fatalf("reorder reconcile: %v", err)
	}
	if second.Handles["root/key:first"] != firstHandle || second.Handles["root/key:second"] != secondHandle {
		t.Fatalf("keyed handles changed: first=%+v/%+v second=%+v/%+v", firstHandle, second.Handles["root/key:first"], secondHandle, second.Handles["root/key:second"])
	}
	if !hasMutation(second.Batch.Operations, MutationTagInsertBefore) {
		t.Fatal("keyed reorder did not emit insert-before")
	}
	if hasMutation(second.Batch.Operations, MutationTagCreateText) || hasMutation(second.Batch.Operations, MutationTagDelete) {
		t.Fatalf("keyed reorder recreated nodes: %+v", second.Batch.Operations)
	}
}

func TestReconcilerRendersStateAndRoutesInputCallback(t *testing.T) {
	registry, err := NewCallbackRegistry()
	if err != nil {
		t.Fatalf("new callback registry: %v", err)
	}
	var calls atomic.Int32
	handle, err := registry.RegisterWithToken(19, func(Event) { calls.Add(1) })
	if err != nil {
		t.Fatalf("register callback: %v", err)
	}
	reconciler, err := NewReconciler(ReconcilerOptions{SessionID: 3, Callbacks: registry})
	if err != nil {
		t.Fatalf("new reconciler: %v", err)
	}
	component := Component{
		Name: "counter",
		Render: func(state State) Node {
			value, _ := state.Get("value")
			return Node{Kind: KindText, Key: "value", Text: value, CallbackToken: handle.Token()}
		},
	}
	first, err := reconciler.Render(component, NewState(1, map[string]string{"value": "one"}))
	if err != nil {
		t.Fatalf("first render: %v", err)
	}
	second, err := reconciler.Render(component, NewState(2, map[string]string{"value": "two"}))
	if err != nil {
		t.Fatalf("second render: %v", err)
	}
	if first.Handles["root"] != second.Handles["root"] {
		t.Fatalf("component state replaced root handle: %+v %+v", first.Handles, second.Handles)
	}
	if !hasTextMutation(second.Batch.Operations, "two") {
		t.Fatalf("state update did not emit set-text: %+v", second.Batch.Operations)
	}
	if _, err := reconciler.DispatchInput(context.Background(), keyEventBatch(1, handle.Token())); err != nil {
		t.Fatalf("dispatch input: %v", err)
	}
	if calls.Load() != 1 {
		t.Fatalf("callback calls = %d, want 1", calls.Load())
	}
}

func TestReconcilerBindsCallbacksToGenerations(t *testing.T) {
	registry, err := NewCallbackRegistry()
	if err != nil {
		t.Fatalf("new callback registry: %v", err)
	}
	var calls atomic.Int32
	reconciler, err := NewReconciler(ReconcilerOptions{SessionID: 4, Callbacks: registry})
	if err != nil {
		t.Fatalf("new reconciler: %v", err)
	}
	first, err := reconciler.Reconcile(View(KeyedText("item", "old")))
	if err != nil {
		t.Fatalf("first reconcile: %v", err)
	}
	identity := "root/key:item"
	handle, err := reconciler.RegisterCallback(identity, func(Event) { calls.Add(1) })
	if err != nil {
		t.Fatalf("register reconciler callback: %v", err)
	}
	firstTarget := first.Handles[identity]
	if _, err := reconciler.DispatchInput(context.Background(), targetedKeyEventBatch(1, handle.Token(), *targetForHandle(firstTarget))); err != nil || calls.Load() != 1 {
		t.Fatalf("dispatch first target = %v calls=%d", err, calls.Load())
	}
	replaced, err := reconciler.Reconcile(View(Node{Kind: KindView, Key: "item"}))
	if err != nil {
		t.Fatalf("replacement reconcile: %v", err)
	}
	secondTarget := replaced.Handles[identity]
	if secondTarget == firstTarget || handle.Disposed() {
		t.Fatalf("callback replacement target = %+v -> %+v disposed=%t", firstTarget, secondTarget, handle.Disposed())
	}
	if _, err := reconciler.DispatchInput(context.Background(), targetedKeyEventBatch(2, handle.Token(), *targetForHandle(firstTarget))); err != nil || calls.Load() != 1 {
		t.Fatalf("stale target dispatch = %v calls=%d", err, calls.Load())
	}
	if _, err := reconciler.DispatchInput(context.Background(), targetedKeyEventBatch(3, handle.Token(), *targetForHandle(secondTarget))); err != nil || calls.Load() != 2 {
		t.Fatalf("replacement target dispatch = %v calls=%d", err, calls.Load())
	}
	if _, err := reconciler.Reconcile(View()); err != nil {
		t.Fatalf("removal reconcile: %v", err)
	}
	if !handle.Disposed() {
		t.Fatal("removed reconciler callback remained registered")
	}
}

func TestReconcilerKeepsForcedCellFallbackInTree(t *testing.T) {
	paint := ForcedCell(customPaintValue())
	paint.Key = "paint"
	reconciler, err := NewReconciler(ReconcilerOptions{SessionID: 5})
	if err != nil {
		t.Fatalf("new reconciler: %v", err)
	}
	result, err := reconciler.Reconcile(View(paint))
	if err != nil {
		t.Fatalf("forced-cell reconcile: %v", err)
	}
	if _, ok := result.Handles["root/key:paint/index:0"]; !ok {
		t.Fatalf("forced-cell fallback was not retained: %+v", result.Handles)
	}
	if !hasMutation(result.Batch.Operations, MutationTagCreateText) {
		t.Fatalf("forced-cell fallback did not create text host: %+v", result.Batch.Operations)
	}
	if hasMutation(result.Batch.Operations, MutationTagSetCustomPaint) {
		t.Fatalf("forced-cell fallback submitted a duplicate rich paint operation: %+v", result.Batch.Operations)
	}
}

func TestReconcilerEmitsTypedCustomPaintMutation(t *testing.T) {
	reconciler, err := NewReconciler(ReconcilerOptions{SessionID: 5})
	if err != nil {
		t.Fatalf("new reconciler: %v", err)
	}
	result, err := reconciler.Reconcile(CustomPaint(customPaintValue()))
	if err != nil {
		t.Fatalf("custom-paint reconcile: %v", err)
	}
	operation := findMutation(result.Batch.Operations, MutationTagSetCustomPaint)
	if operation == nil || operation.CustomPaint == nil || operation.CustomPaint.ID != "charts.sparkline" {
		t.Fatalf("typed custom-paint mutation = %+v", operation)
	}
}

func TestReconcilerSubmitsOneCoarseBatchToNativeSession(t *testing.T) {
	runtimeOwner, err := NewRuntime()
	if err != nil {
		t.Fatalf("new runtime: %v", err)
	}
	session, err := runtimeOwner.OpenSession(20, 4)
	if err != nil {
		t.Fatalf("open session: %v", err)
	}
	reconciler, err := NewReconcilerForSession(session)
	if err != nil {
		t.Fatalf("new native reconciler: %v", err)
	}
	if reconciler.Callbacks() != session.Callbacks() {
		t.Fatal("native reconciler did not reuse the session callback registry")
	}
	root := View(KeyedText("left", "left"), KeyedText("right", "right"), CustomPaint(customPaintValue()))
	prepared, err := reconciler.Reconcile(root)
	if err != nil || prepared.Transaction != 1 || !hasMutation(prepared.Batch.Operations, MutationTagCreateRoot) {
		t.Fatalf("prepare reconciled tree = %+v, %v", prepared, err)
	}
	if len(reconciler.records) != 0 || reconciler.pending == nil {
		t.Fatalf("session-bound preparation published state: records=%d pending=%v", len(reconciler.records), reconciler.pending != nil)
	}
	receipt, result, err := reconciler.Submit(root)
	if err != nil {
		t.Fatalf("submit reconciled tree: %v", err)
	}
	if !receipt.Accepted || receipt.Transaction != result.Transaction || result.Transaction != prepared.Transaction || !hasMutation(result.Batch.Operations, MutationTagCreateRoot) {
		t.Fatalf("unexpected receipt/result: %+v %+v", receipt, result)
	}
	if len(reconciler.records) == 0 || reconciler.pending != nil {
		t.Fatalf("accepted submission did not acknowledge state: records=%d pending=%v", len(reconciler.records), reconciler.pending != nil)
	}
	reorderedReceipt, reordered, err := reconciler.Submit(View(KeyedText("right", "right"), KeyedText("left", "left"), CustomPaint(customPaintValue())))
	if err != nil || !reorderedReceipt.Accepted || !hasMutation(reordered.Batch.Operations, MutationTagInsertBefore) {
		t.Fatalf("submit reordered tree = %+v, %+v, %v", reorderedReceipt, reordered.Batch.Operations, err)
	}
	if err := session.Close(); err != nil {
		t.Fatalf("close session: %v", err)
	}
	if err := runtimeOwner.Close(); err != nil {
		t.Fatalf("close runtime: %v", err)
	}
}

func TestPreparedBatchUsesPrivateBytesAndRejectsCallerMutation(t *testing.T) {
	runtimeOwner, err := NewRuntime()
	if err != nil {
		t.Fatalf("new runtime: %v", err)
	}
	session, err := runtimeOwner.OpenSession(20, 4)
	if err != nil {
		t.Fatalf("open session: %v", err)
	}
	reconciler, err := NewReconcilerForSession(session)
	if err != nil {
		t.Fatalf("new native reconciler: %v", err)
	}
	root := View(CustomPaint(customPaintValue()))
	prepared, err := reconciler.Reconcile(root)
	if err != nil {
		t.Fatalf("prepare tree: %v", err)
	}
	prepared.Encoded[0] ^= 0xff
	if _, _, err := reconciler.SubmitPrepared(prepared); !errors.Is(err, ErrPreparedStale) {
		t.Fatalf("mutated prepared bytes error = %v", err)
	}
	if len(reconciler.records) != 0 || reconciler.pending == nil {
		t.Fatalf("stale prepared batch advanced state: records=%d pending=%v", len(reconciler.records), reconciler.pending != nil)
	}
	valid, err := reconciler.Reconcile(root)
	if err != nil {
		t.Fatalf("reprepare tree: %v", err)
	}
	receipt, admitted, err := reconciler.SubmitPrepared(valid)
	if err != nil || !receipt.Accepted || receipt.Transaction != 1 || admitted.Transaction != 1 {
		t.Fatalf("submit private prepared bytes = receipt=%+v admitted=%+v err=%v", receipt, admitted, err)
	}
	if err := session.Close(); err != nil {
		t.Fatalf("close session: %v", err)
	}
	if err := runtimeOwner.Close(); err != nil {
		t.Fatalf("close runtime: %v", err)
	}
}

func TestReconcilerCopiesNestedCustomPaintBeforePublishing(t *testing.T) {
	reconciler, err := NewReconciler()
	if err != nil {
		t.Fatalf("new reconciler: %v", err)
	}
	first, err := reconciler.Reconcile(CustomPaint(customPaintValue()))
	if err != nil {
		t.Fatalf("first custom-paint reconcile: %v", err)
	}
	operation := findMutation(first.Batch.Operations, MutationTagSetCustomPaint)
	if operation == nil || operation.CustomPaint == nil {
		t.Fatal("missing custom-paint operation")
	}
	operation.CustomPaint.Payload.Commands[0].Point.X = 2
	operation.CustomPaint.Fallback.Cell.Text = "mutated"
	second, err := reconciler.Reconcile(CustomPaint(customPaintValue()))
	if err != nil {
		t.Fatalf("second custom-paint reconcile: %v", err)
	}
	if hasMutation(second.Batch.Operations, MutationTagSetCustomPaint) {
		t.Fatalf("caller mutation changed retained custom paint: %+v", second.Batch.Operations)
	}
}

func TestReconcilerRejectsInvalidTreesAtomically(t *testing.T) {
	reconciler, err := NewReconciler()
	if err != nil {
		t.Fatalf("new reconciler: %v", err)
	}
	if _, err := reconciler.Reconcile(View(KeyedText("same", "A"), KeyedText("same", "B"))); !errors.Is(err, ErrDuplicateKey) {
		t.Fatalf("duplicate key error = %v", err)
	}
	if _, err := reconciler.Reconcile(Node{Kind: KindText, Children: []Node{Text("invalid")}}); !errors.Is(err, ErrInvalidNode) {
		t.Fatalf("invalid text tree error = %v", err)
	}
	result, err := reconciler.Reconcile(Text("valid"))
	if err != nil || !hasMutation(result.Batch.Operations, MutationTagCreateRoot) {
		t.Fatalf("reconciler did not recover after rejected trees: %+v %v", result, err)
	}
}

func TestReconcilerDoesNotCloseExplicitCallbackRegistry(t *testing.T) {
	registry, err := NewCallbackRegistry()
	if err != nil {
		t.Fatalf("new callback registry: %v", err)
	}
	reconciler, err := NewReconciler(ReconcilerOptions{Callbacks: registry})
	if err != nil {
		t.Fatalf("new reconciler: %v", err)
	}
	if _, err := reconciler.Dispose(); err != nil {
		t.Fatalf("dispose reconciler: %v", err)
	}
	if registry.Closed() {
		t.Fatal("reconciler closed an explicitly owned callback registry")
	}
	_ = registry.Close()
}

func hasMutation(operations []Mutation, kind MutationKind) bool {
	for _, operation := range operations {
		if operation.Kind == kind {
			return true
		}
	}
	return false
}

func countMutations(operations []Mutation, kind MutationKind) int {
	count := 0
	for _, operation := range operations {
		if operation.Kind == kind {
			count++
		}
	}
	return count
}

func mutationsOfKind(operations []Mutation, kind MutationKind) []Mutation {
	selected := make([]Mutation, 0)
	for _, operation := range operations {
		if operation.Kind == kind {
			selected = append(selected, operation)
		}
	}
	return selected
}

func hasTextMutation(operations []Mutation, text string) bool {
	for _, operation := range operations {
		if operation.Kind == MutationTagSetText && operation.Text == text {
			return true
		}
	}
	return false
}

func findMutation(operations []Mutation, kind MutationKind) *Mutation {
	for index := range operations {
		if operations[index].Kind == kind {
			return &operations[index]
		}
	}
	return nil
}

func customPaintValue() CustomPaintNode {
	return CustomPaintNode{
		ID:       "charts.sparkline",
		Revision: Version{Major: 0, Minor: 1},
		Payload: CustomPaintPayload{
			Kind: PaintPath,
			Commands: []CustomPaintPathCommand{
				{Kind: PathMoveTo, Point: CustomPaintPoint{X: 0, Y: 1}},
				{Kind: PathLineTo, Point: CustomPaintPoint{X: 3, Y: 0}},
			},
			Fill: CustomPaintColor{Red: 1, Green: 2, Blue: 3, Alpha: 255},
		},
		Bounds: CustomPaintRect{X: 0, Y: 0, Width: 4, Height: 2},
		Clip:   &CustomPaintRect{X: 0, Y: 0, Width: 4, Height: 2},
		Damage: CustomPaintRect{X: 0, Y: 0, Width: 4, Height: 2},
		Semantics: CustomPaintSemantics{
			Role:        PaintGraphic,
			Label:       "sparkline",
			Value:       "42",
			HasValue:    true,
			Description: "",
		},
		Fallback: &CustomPaintFallback{
			Kind: PaintFallbackCell,
			Cell: &CustomPaintCellFallback{
				Kind:  FallbackSolid,
				Color: CustomPaintColor{Red: 1, Green: 2, Blue: 3, Alpha: 255},
			},
		},
	}
}

func ptrCustomPaint(value CustomPaintNode) *CustomPaintNode { return &value }

type nativeWireFixture struct {
	Compatibility struct {
		Vectors []struct {
			ID  string `json:"id"`
			Hex string `json:"hex"`
		} `json:"vectors"`
	} `json:"compatibility"`
}

func readNativeWireFixture(t *testing.T) nativeWireFixture {
	_, source, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("locate Go fixture test")
	}
	bytes, err := os.ReadFile(filepath.Join(filepath.Dir(source), "..", "..", "spec", "sytui", "native-wire.json"))
	if err != nil {
		t.Fatalf("read shared native wire fixture: %v", err)
	}
	var fixture nativeWireFixture
	if err := json.Unmarshal(bytes, &fixture); err != nil {
		t.Fatalf("decode shared native wire fixture: %v", err)
	}
	return fixture
}
