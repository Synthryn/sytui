package sytui

import (
	"bytes"
	"errors"
	"strings"
	"testing"
)

func mediaSource(node uint64, size int) Mutation {
	return Mutation{
		Kind:   MutationTagSetProperty,
		Handle: Handle{Session: 1, Node: node, Generation: 1},
		Name:   "image.source",
		Value:  PropertyValue{Kind: PropertyValueBytes, Bytes: make([]byte, size)},
	}
}

func commit() Mutation { return Mutation{Kind: MutationTagCommit, Transaction: 1} }

func TestMediaPropertyAcceptsOneMebibyteAndRefusesOneMore(t *testing.T) {
	encoded, err := EncodeMutations([]Mutation{mediaSource(2, NativeWireMaxMediaBytes), commit()})
	if err != nil {
		t.Fatalf("1 MiB media property rejected: %v", err)
	}
	if len(encoded) <= 1_048_576 || uint64(len(encoded)) > MaxBatchBytes {
		t.Fatalf("encoded batch length %d outside (1 MiB, %d]", len(encoded), MaxBatchBytes)
	}
	if !bytes.Contains(encoded, make([]byte, NativeWireMaxMediaBytes)) {
		t.Fatal("encoded batch lost the media payload")
	}
	_, err = EncodeMutations([]Mutation{mediaSource(2, NativeWireMaxMediaBytes+1), commit()})
	if !errors.Is(err, ErrInvalidNode) {
		t.Fatalf("1 MiB + 1 media property error = %v", err)
	}
}

func TestMediaBatchBudgetIsSharedAndSeparateFromText(t *testing.T) {
	if _, err := EncodeMutations([]Mutation{mediaSource(2, NativeWireMaxMediaBytes), mediaSource(3, NativeWireMaxMediaBytes), commit()}); err != nil {
		t.Fatalf("two full media properties rejected: %v", err)
	}
	_, err := EncodeMutations([]Mutation{mediaSource(2, NativeWireMaxMediaBytes), mediaSource(3, NativeWireMaxMediaBytes), mediaSource(4, 1), commit()})
	if !errors.Is(err, ErrInvalidNode) || !strings.Contains(err.Error(), "media") {
		t.Fatalf("media batch budget error = %v", err)
	}
	// Media never consumes the 64 KiB text budget, and text keeps its original cap.
	text := Mutation{
		Kind:   MutationTagSetProperty,
		Handle: Handle{Session: 1, Node: 2, Generation: 1},
		Name:   "alt",
		Value:  PropertyValue{Kind: PropertyValueText, Text: strings.Repeat("x", NativeWireMaxTextBytes-len("alt")-len("image.source"))},
	}
	if _, err := EncodeMutations([]Mutation{text, mediaSource(2, NativeWireMaxMediaBytes), commit()}); err != nil {
		t.Fatalf("full text plus full media rejected: %v", err)
	}
	text.Value = PropertyValue{Kind: PropertyValueText, Text: strings.Repeat("x", NativeWireMaxTextBytes-len("alt")-len("image.source")+1)}
	if _, err := EncodeMutations([]Mutation{text, mediaSource(2, 1), commit()}); !errors.Is(err, ErrInvalidNode) {
		t.Fatalf("text budget + 1 error = %v", err)
	}
}
