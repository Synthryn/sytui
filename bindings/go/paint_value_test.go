package sytui

import (
	"bytes"
	"encoding/hex"
	"errors"
	"testing"
)

func TestRichPaintWireVectorsAndHistoricalRefusal(t *testing.T) {
	handle := Handle{Session: 1, Node: 1, Generation: 1}
	gradient := &StyleGradient{Stops: []StyleGradientStop{{Position: 0, Color: StylePaintColor{Kind: StylePaintANSI16, Index: 12}}, {Position: 10000, Color: StylePaintColor{Kind: StylePaintANSI256, Index: 200}}}}
	shadow := &StyleShadow{OffsetX: -1, OffsetY: 2, BlurRadius: 3, Spread: 4, Color: StylePaintColor{Kind: StylePaintRGBA, Red: 1, Green: 2, Blue: 3, Alpha: 4}}
	cases := []struct {
		id string
		op Mutation
	}{
		{"mutation-gradient", Mutation{Kind: MutationTagSetStyle, Handle: handle, Name: "gradient", Value: PropertyValue{Kind: PropertyValueGradient, Gradient: gradient}}},
		{"mutation-gradient-none", Mutation{Kind: MutationTagSetStyle, Handle: handle, Name: "gradient", Value: PropertyValue{Kind: PropertyValueGradient}}},
		{"mutation-shadow", Mutation{Kind: MutationTagSetStyle, Handle: handle, Name: "shadow", Value: PropertyValue{Kind: PropertyValueShadow, Shadow: shadow}}},
		{"mutation-shadow-none", Mutation{Kind: MutationTagSetStyle, Handle: handle, Name: "shadow", Value: PropertyValue{Kind: PropertyValueShadow}}},
		{"mutation-parameter-ansi16", Mutation{Kind: MutationTagSetStyleParameter, Parameter: StyleParameterID{Program: 1, SlotOwner: 2}, Value: StyleParameterValue{Kind: StyleParameterValueSemanticColor, SemanticColor: StyleParameterSemanticColor{Kind: StyleParameterSemanticColorANSI16, Index: 12}}}},
		{"mutation-parameter-ansi256", Mutation{Kind: MutationTagSetStyleParameter, Parameter: StyleParameterID{Program: 1, SlotOwner: 2}, Value: StyleParameterValue{Kind: StyleParameterValueSemanticColor, SemanticColor: StyleParameterSemanticColor{Kind: StyleParameterSemanticColorANSI256, Index: 200}}}},
	}
	fixture := readNativeWireFixture(t)
	for _, test := range cases {
		t.Run(test.id, func(t *testing.T) {
			var expected []byte
			for _, vector := range fixture.Compatibility.Vectors {
				if vector.ID == test.id {
					var err error
					expected, err = hex.DecodeString(vector.Hex)
					if err != nil {
						t.Fatal(err)
					}
					break
				}
			}
			if expected == nil {
				t.Fatalf("missing independent vector %s", test.id)
			}
			ops := []Mutation{test.op, {Kind: MutationTagCommit, Transaction: 1}}
			actual, err := EncodeMutations(ops)
			if err != nil || !bytes.Equal(actual, expected) {
				t.Fatalf("wire mismatch: got %x error %v want %x", actual, err, expected)
			}
			if _, err := EncodeMutationBatch(MutationBatch{Revision: Version{Major: 0, Minor: 5}, Operations: ops}); !errors.Is(err, ErrInvalidNode) {
				t.Fatalf("old revision admitted rich value: %v", err)
			}
		})
	}
}

func TestRichPaintBoundsAndPropertyRefusal(t *testing.T) {
	handle := Handle{Session: 1, Node: 1, Generation: 1}
	for _, value := range []PropertyValue{
		{Kind: PropertyValueGradient, Gradient: &StyleGradient{}},
		{Kind: PropertyValueGradient, Gradient: &StyleGradient{Stops: make([]StyleGradientStop, 257)}},
		{Kind: PropertyValueGradient, Gradient: &StyleGradient{Stops: []StyleGradientStop{{Position: 1}, {Position: 0}}}},
		{Kind: PropertyValueGradient, Gradient: &StyleGradient{Stops: []StyleGradientStop{{Color: StylePaintColor{Kind: StylePaintANSI16, Index: 16}}}}},
		{Kind: PropertyValueShadow, Shadow: &StyleShadow{OffsetX: -32769}},
		{Kind: PropertyValueShadow, Shadow: &StyleShadow{BlurRadius: 32769}},
	} {
		if _, err := EncodeMutations([]Mutation{{Kind: MutationTagSetStyle, Handle: handle, Name: "paint", Value: value}, {Kind: MutationTagCommit, Transaction: 1}}); !errors.Is(err, ErrInvalidNode) {
			t.Fatalf("invalid rich value admitted: %+v error %v", value, err)
		}
	}
	if _, err := EncodeMutations([]Mutation{{Kind: MutationTagSetProperty, Handle: handle, Name: "gradient", Value: PropertyValue{Kind: PropertyValueGradient}}, {Kind: MutationTagCommit, Transaction: 1}}); !errors.Is(err, ErrInvalidNode) {
		t.Fatalf("rich host property admitted: %v", err)
	}
	maximal := PropertyValue{Kind: PropertyValueGradient, Gradient: &StyleGradient{Stops: make([]StyleGradientStop, 256)}}
	if _, err := EncodeMutations([]Mutation{{Kind: MutationTagSetStyle, Handle: handle, Name: "gradient", Value: maximal}, {Kind: MutationTagCommit, Transaction: 1}}); err != nil {
		t.Fatalf("256 duplicate default stops refused: %v", err)
	}
}
