package sytui

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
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
	}
	if !foundMutation || !foundEvent {
		t.Fatalf("shared native wire fixture missing vectors: mutation=%t event=%t", foundMutation, foundEvent)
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

func TestReconcilerKeepsForcedCellFallbackInTree(t *testing.T) {
	paint := ForcedCell(Text("A"))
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
	receipt, result, err := reconciler.Submit(View(KeyedText("left", "left"), KeyedText("right", "right")))
	if err != nil {
		t.Fatalf("submit reconciled tree: %v", err)
	}
	if !receipt.Accepted || receipt.Transaction != result.Transaction {
		t.Fatalf("unexpected receipt/result: %+v %+v", receipt, result)
	}
	reorderedReceipt, reordered, err := reconciler.Submit(View(KeyedText("right", "right"), KeyedText("left", "left")))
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

func hasMutation(operations []Mutation, kind MutationKind) bool {
	for _, operation := range operations {
		if operation.Kind == kind {
			return true
		}
	}
	return false
}

func hasTextMutation(operations []Mutation, text string) bool {
	for _, operation := range operations {
		if operation.Kind == MutationTagSetText && operation.Text == text {
			return true
		}
	}
	return false
}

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
