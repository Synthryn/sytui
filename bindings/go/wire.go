package sytui

// This file mirrors the checked-in native-wire.json contract. Keep protocol
// values here in lockstep with the generated TypeScript declarations; Go does
// not import the TypeScript package at runtime.

const (
	MutationMagic = "SYTM"
	EventMagic    = "SYTE"

	ProtocolMajor uint16 = 0
	ProtocolMinor uint16 = 4

	MutationTagCreateRoot    MutationKind = 1
	MutationTagCreateView    MutationKind = 2
	MutationTagCreateText    MutationKind = 3
	MutationTagSetText       MutationKind = 4
	MutationTagAppend        MutationKind = 5
	MutationTagCallback      MutationKind = 6
	MutationTagCommit        MutationKind = 7
	MutationTagRemove        MutationKind = 8
	MutationTagDelete        MutationKind = 9
	MutationTagInsertBefore  MutationKind = 10
	MutationTagCallbackToken MutationKind = MutationTagCallback

	MaxMutationRecords = 4_096
	MaxMutationText    = 65_536
)

const (
	EventTagKey        byte = 1
	EventTagPointer    byte = 2
	EventTagResize     byte = 3
	EventTagFocus      byte = 4
	EventTagCommand    byte = 5
	EventTagDiagnostic byte = 6
	EventTagLifecycle  byte = 7
	NativeWireRevision      = "0.5"
	NativeSpecRevision      = "0.10"
)

// NativeProtocolVersion is the version emitted by the mutation encoder.
var NativeProtocolVersion = Version{Major: ProtocolMajor, Minor: ProtocolMinor}
