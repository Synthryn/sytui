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
