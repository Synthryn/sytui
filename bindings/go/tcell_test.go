package sytui

import (
	"bytes"
	"errors"
	"sync"
	"testing"

	"github.com/gdamore/tcell/v2"
)

func simulationScreen(t *testing.T, columns, rows int) tcell.SimulationScreen {
	t.Helper()
	screen := tcell.NewSimulationScreen("UTF-8")
	if err := screen.Init(); err != nil {
		t.Fatalf("init simulation screen: %v", err)
	}
	screen.SetSize(columns, rows)
	t.Cleanup(screen.Fini)
	return screen
}

func TestTcellScreenAdapterCapturesCompleteWideFrame(t *testing.T) {
	screen := simulationScreen(t, 6, 2)
	style := tcell.StyleDefault.Foreground(tcell.ColorRed).Bold(true)
	screen.SetContent(0, 0, 'H', nil, style)
	screen.SetContent(1, 0, '界', nil, style)

	adapter, err := NewTcellScreenAdapter(screen, nil)
	if err != nil {
		t.Fatalf("new adapter: %v", err)
	}
	if err := adapter.ShowCursor(4, 1); err != nil {
		t.Fatalf("show cursor: %v", err)
	}
	frame, err := adapter.Capture()
	if err != nil {
		t.Fatalf("capture: %v", err)
	}
	if frame.Columns != 6 || frame.Rows != 2 || len(frame.Cells) != 12 {
		t.Fatalf("unexpected frame shape: %+v", frame)
	}
	if frame.UnicodeProfileHash != DefaultUnicodeProfileHash {
		t.Fatalf("unexpected Unicode profile hash: %q", frame.UnicodeProfileHash)
	}
	if err := adapter.SetUnicodeProfileHash(CJKWideUnicodeProfileHash); err != nil {
		t.Fatalf("set CJK-wide Unicode profile: %v", err)
	}
	frame, err = adapter.Capture()
	if err != nil || frame.UnicodeProfileHash != CJKWideUnicodeProfileHash {
		t.Fatalf("capture did not retain Unicode profile: %q, %v", frame.UnicodeProfileHash, err)
	}
	if frame.Cells[0].Kind != TcellFrameCellHead || frame.Cells[0].Text != "H" || frame.Cells[0].Width != 1 {
		t.Fatalf("unexpected ASCII cell: %+v", frame.Cells[0])
	}
	if frame.Cells[1].Kind != TcellFrameCellHead || frame.Cells[1].Text != "界" || frame.Cells[1].Width != 2 {
		t.Fatalf("unexpected wide head: %+v", frame.Cells[1])
	}
	if frame.Cells[2].Kind != TcellFrameCellContinuation || frame.Cells[2].Width != 0 {
		t.Fatalf("unexpected wide continuation: %+v", frame.Cells[2])
	}
	if frame.Cursor == nil || frame.Cursor.Column != 4 || frame.Cursor.Row != 1 || !frame.Cursor.Visible {
		t.Fatalf("unexpected cursor: %+v", frame.Cursor)
	}
	if err := adapter.SetCursor(3, 0, true); err != nil {
		t.Fatalf("set adapter cursor: %v", err)
	}
	frame, err = adapter.Capture()
	if err != nil || frame.Cursor == nil || frame.Cursor.Column != 3 || frame.Cursor.Row != 0 {
		t.Fatalf("adapter cursor did not override provider: %+v, %v", frame.Cursor, err)
	}
	if err := frame.Validate(); err != nil {
		t.Fatalf("validate captured frame: %v", err)
	}
	encoded, err := EncodeCellFrame(frame)
	if err != nil {
		t.Fatalf("encode frame: %v", err)
	}
	decoded, err := DecodeCellFrame(encoded)
	if err != nil {
		t.Fatalf("decode frame: %v", err)
	}
	if decoded.Cells[1] != frame.Cells[1] || decoded.Cells[2] != frame.Cells[2] {
		t.Fatalf("round-trip cells changed: %+v", decoded.Cells[1:3])
	}
}

func oneCellFrame(id uint64) TcellFrame {
	return TcellFrame{
		FrameID: id,
		Columns: 1,
		Rows:    1,
		Cells: []TcellFrameCell{{
			Kind:  TcellFrameCellEmpty,
			Width: 1,
			Text:  " ",
		}},
	}
}

func putNativeU32(bytes []byte, value uint32) {
	for index := 0; index < 4; index++ {
		bytes[index] = byte(value >> (8 * index))
	}
}

func TestTcellScreenAdapterMapsInputAndResize(t *testing.T) {
	screen := simulationScreen(t, 5, 2)
	adapter, err := NewTcellScreenAdapter(screen, nil)
	if err != nil {
		t.Fatalf("new adapter: %v", err)
	}
	key, err := adapter.MapEvent(tcell.NewEventKey(tcell.KeyRune, 'x', tcell.ModCtrl))
	if err != nil {
		t.Fatalf("map key: %v", err)
	}
	if key.Kind != EventKey || key.Sequence != 1 || key.Key == "" || key.Text != "x" || key.Modifiers != ModifierControl || !key.HasText {
		t.Fatalf("unexpected key event: %+v", key)
	}
	modified, err := MapTcellEvent(tcell.NewEventKey(tcell.KeyRune, 'x', tcell.ModShift|tcell.ModCtrl|tcell.ModAlt|tcell.ModMeta))
	if err != nil || modified.Modifiers != ModifierShift|ModifierControl|ModifierAlt|ModifierMeta {
		t.Fatalf("named modifier mapping = %+v, %v", modified, err)
	}
	screen.SetSize(7, 3)
	resize, err := adapter.MapEvent(tcell.NewEventResize(7, 3))
	if err != nil {
		t.Fatalf("map resize: %v", err)
	}
	if resize.Kind != EventResize || resize.Sequence != 2 || resize.Columns != 7 || resize.Rows != 3 {
		t.Fatalf("unexpected resize event: %+v", resize)
	}
	frame, err := adapter.Capture()
	if err != nil || frame.Columns != 7 || frame.Rows != 3 || len(frame.Cells) != 21 {
		t.Fatalf("unexpected resized frame: %+v, %v", frame, err)
	}
	if _, err := MapTcellEvent(nil); !errors.Is(err, ErrUnsupportedTcellEvent) {
		t.Fatalf("nil event error = %v", err)
	}
	if _, err := MapTcellEvent(tcell.NewEventMouse(1, 1, tcell.Button1, tcell.ModNone)); !errors.Is(err, ErrUnsupportedTcellEvent) {
		t.Fatalf("stateless mouse error = %v", err)
	}
}

func TestCellFrameRejectsZeroIDBeforeAndAtCABI(t *testing.T) {
	if _, err := EncodeCellFrame(oneCellFrame(0)); !errors.Is(err, ErrInvalidCellFrame) {
		t.Fatalf("zero frame ID encode error = %v", err)
	}
	runtimeOwner, err := NewRuntime()
	if err != nil {
		t.Fatalf("new runtime: %v", err)
	}
	t.Cleanup(func() { _ = runtimeOwner.Close() })
	session, err := runtimeOwner.OpenSession(1, 1)
	if err != nil {
		t.Fatalf("open session: %v", err)
	}
	t.Cleanup(func() { _ = session.Close() })
	encoded, err := EncodeCellFrame(oneCellFrame(1))
	if err != nil {
		t.Fatalf("encode frame: %v", err)
	}
	putNativeU64(encoded[8:], 0)
	if _, err := session.SubmitCellFrame(encoded); err == nil {
		t.Fatal("C ABI accepted zero frame ID")
	}
}

func TestCellFrameNativeAdmissionUsesGraphemeWidth(t *testing.T) {
	runtimeOwner, err := NewRuntime()
	if err != nil {
		t.Fatalf("new runtime: %v", err)
	}
	t.Cleanup(func() { _ = runtimeOwner.Close() })
	session, err := runtimeOwner.OpenSession(2, 1)
	if err != nil {
		t.Fatalf("open session: %v", err)
	}
	t.Cleanup(func() { _ = session.Close() })

	invalid, err := EncodeCellFrame(TcellFrame{
		FrameID: 1,
		Columns: 1,
		Rows:    1,
		Cells: []TcellFrameCell{{
			Kind:  TcellFrameCellHead,
			Width: 1,
			Text:  "a",
		}},
	})
	if err != nil {
		t.Fatalf("encode invalid-width fixture: %v", err)
	}
	invalid = append(invalid, 'b')
	putNativeU32(invalid[130:], 2)
	if _, err := session.SubmitCellFrame(invalid); err == nil {
		t.Fatal("C ABI accepted a width-one multi-grapheme cell")
	} else {
		var nativeErr *Error
		if !errors.As(err, &nativeErr) || nativeErr.Code != StatusProtocolError {
			t.Fatalf("invalid width error = %v", err)
		}
	}

	combining, err := EncodeCellFrame(TcellFrame{
		FrameID: 1,
		Columns: 1,
		Rows:    1,
		Cells: []TcellFrameCell{{
			Kind:  TcellFrameCellHead,
			Width: 1,
			Text:  "a\u0301",
		}},
	})
	if err != nil {
		t.Fatalf("encode combining fixture: %v", err)
	}
	if receipt, err := session.SubmitCellFrame(combining); err != nil || !receipt.Accepted || receipt.Transaction != 1 {
		t.Fatalf("combining cell admission: %+v, %v", receipt, err)
	}

	wide, err := EncodeCellFrame(TcellFrame{
		FrameID: 2,
		Columns: 2,
		Rows:    1,
		Cells: []TcellFrameCell{
			{Kind: TcellFrameCellHead, Width: 2, Text: "界"},
			{Kind: TcellFrameCellContinuation},
		},
	})
	if err != nil {
		t.Fatalf("encode wide fixture: %v", err)
	}
	if receipt, err := session.SubmitCellFrame(wide); err != nil || !receipt.Accepted || receipt.Transaction != 2 {
		t.Fatalf("wide cell admission: %+v, %v", receipt, err)
	}

	cjkWide, err := EncodeCellFrame(TcellFrame{
		FrameID:            1,
		Columns:            2,
		Rows:               1,
		UnicodeProfileHash: CJKWideUnicodeProfileHash,
		Cells: []TcellFrameCell{
			{Kind: TcellFrameCellHead, Width: 2, Text: "·"},
			{Kind: TcellFrameCellContinuation},
		},
	})
	if err != nil {
		t.Fatalf("encode CJK-wide fixture: %v", err)
	}
	cjkSession, err := runtimeOwner.OpenSession(2, 1)
	if err != nil {
		t.Fatalf("open CJK-wide session: %v", err)
	}
	t.Cleanup(func() { _ = cjkSession.Close() })
	if receipt, err := cjkSession.SubmitCellFrame(cjkWide); err != nil || !receipt.Accepted || receipt.Transaction != 1 {
		t.Fatalf("CJK-wide cell admission: %+v, %v", receipt, err)
	}

	mismatchedProfile := append([]byte(nil), cjkWide...)
	copy(mismatchedProfile[36:100], bytes.Repeat([]byte{'0'}, cellFrameProfileHashBytes))
	if _, err := cjkSession.SubmitCellFrame(mismatchedProfile); err == nil {
		t.Fatal("C ABI accepted a table-version-mismatched profile hash")
	} else {
		var nativeErr *Error
		if !errors.As(err, &nativeErr) || nativeErr.Code != StatusProtocolError {
			t.Fatalf("profile mismatch error = %v", err)
		}
	}
}

func TestCellFrameAndSemanticCommitsShareTransactionAuthority(t *testing.T) {
	runtimeOwner, err := NewRuntime()
	if err != nil {
		t.Fatalf("new runtime: %v", err)
	}
	t.Cleanup(func() { _ = runtimeOwner.Close() })
	session, err := runtimeOwner.OpenSession(4, 2)
	if err != nil {
		t.Fatalf("open session: %v", err)
	}
	t.Cleanup(func() { _ = session.Close() })
	frameOne, err := EncodeCellFrame(oneCellFrame(1))
	if err != nil {
		t.Fatalf("encode first frame: %v", err)
	}
	if receipt, err := session.SubmitCellFrame(frameOne); err != nil || !receipt.Accepted || receipt.Transaction != 1 {
		t.Fatalf("submit first frame: %+v, %v", receipt, err)
	}
	sessionID, err := session.SessionID()
	if err != nil {
		t.Fatalf("session ID: %v", err)
	}
	if _, err := session.Submit(sceneBatchWithTransaction(sessionID, 1)); err == nil {
		t.Fatal("semantic duplicate transaction was accepted")
	}
	if receipt, err := session.Submit(sceneBatchWithTransaction(sessionID, 2)); err != nil || !receipt.Accepted || receipt.Transaction != 2 {
		t.Fatalf("submit semantic transaction: %+v, %v", receipt, err)
	}
	frameTwo, err := EncodeCellFrame(oneCellFrame(2))
	if err != nil {
		t.Fatalf("encode duplicate frame: %v", err)
	}
	if _, err := session.SubmitCellFrame(frameTwo); err == nil {
		t.Fatal("external duplicate transaction was accepted")
	}
	frameThree, err := EncodeCellFrame(oneCellFrame(3))
	if err != nil {
		t.Fatalf("encode third frame: %v", err)
	}
	if receipt, err := session.SubmitCellFrame(frameThree); err != nil || !receipt.Accepted || receipt.Transaction != 3 {
		t.Fatalf("submit third frame: %+v, %v", receipt, err)
	}
	events, err := session.DrainEvents(3)
	if err != nil || len(events) != 3 || events[0].Transaction != 1 || events[1].Transaction != 2 || events[2].Transaction != 3 {
		t.Fatalf("interleaved events: %+v, %v", events, err)
	}
	first, err := session.DrainCellFrame()
	if err != nil || first.Transaction != 1 {
		t.Fatalf("first frame drain: %+v, %v", first, err)
	}
	third, err := session.DrainCellFrame()
	if err != nil || third.Transaction != 3 {
		t.Fatalf("third frame drain: %+v, %v", third, err)
	}
}

func TestReconcilerAndTcellAdapterShareSessionTransactions(t *testing.T) {
	screen := simulationScreen(t, 4, 2)
	runtimeOwner, err := NewRuntime()
	if err != nil {
		t.Fatalf("new runtime: %v", err)
	}
	t.Cleanup(func() { _ = runtimeOwner.Close() })
	session, err := runtimeOwner.OpenSession(4, 2)
	if err != nil {
		t.Fatalf("open session: %v", err)
	}
	t.Cleanup(func() { _ = session.Close() })
	reconciler, err := NewReconcilerForSession(session)
	if err != nil {
		t.Fatalf("new reconciler: %v", err)
	}
	adapter, err := NewTcellScreenAdapter(screen, session)
	if err != nil {
		t.Fatalf("new adapter: %v", err)
	}
	nativeReceipt, _, err := reconciler.Submit(Text("native"))
	if err != nil || nativeReceipt.Transaction != 1 {
		t.Fatalf("native commit: %+v, %v", nativeReceipt, err)
	}
	frameReceipt, frame, err := adapter.Commit()
	if err != nil || frameReceipt.Transaction != 2 || frame.FrameID != 2 {
		t.Fatalf("tcell commit: receipt=%+v frame=%+v err=%v", frameReceipt, frame, err)
	}
	updatedReceipt, _, err := reconciler.Submit(Text("native again"))
	if err != nil || updatedReceipt.Transaction != 3 {
		t.Fatalf("second native commit: %+v, %v", updatedReceipt, err)
	}
	events, err := session.DrainEvents(3)
	if err != nil || len(events) != 3 || events[0].Transaction != 1 || events[1].Transaction != 2 || events[2].Transaction != 3 {
		t.Fatalf("shared transaction events: %+v, %v", events, err)
	}
	frameOutput, err := session.DrainCellFrame()
	if err != nil || frameOutput.Transaction != 2 {
		t.Fatalf("shared transaction frame: %+v, %v", frameOutput, err)
	}
}

func TestPreparedReconciliationRebasesAfterTcellOvertake(t *testing.T) {
	screen := simulationScreen(t, 4, 2)
	runtimeOwner, err := NewRuntime()
	if err != nil {
		t.Fatalf("new runtime: %v", err)
	}
	t.Cleanup(func() { _ = runtimeOwner.Close() })
	session, err := runtimeOwner.OpenSession(4, 2)
	if err != nil {
		t.Fatalf("open session: %v", err)
	}
	t.Cleanup(func() { _ = session.Close() })
	reconciler, err := NewReconcilerForSession(session)
	if err != nil {
		t.Fatalf("new reconciler: %v", err)
	}
	adapter, err := NewTcellScreenAdapter(screen, session)
	if err != nil {
		t.Fatalf("new adapter: %v", err)
	}
	prepared, err := reconciler.Reconcile(Text("prepared"))
	if err != nil || prepared.Transaction != 1 {
		t.Fatalf("prepare reconciled tree: %+v, %v", prepared, err)
	}
	frameReceipt, frame, err := adapter.Commit()
	if err != nil || !frameReceipt.Accepted || frameReceipt.Transaction != 2 || frame.FrameID != 2 {
		t.Fatalf("overtaking tcell commit: receipt=%+v frame=%+v err=%v", frameReceipt, frame, err)
	}
	receipt, admitted, err := reconciler.SubmitPrepared(prepared)
	if err != nil || !receipt.Accepted || receipt.Transaction != 3 || admitted.Transaction != 3 {
		t.Fatalf("rebased prepared commit: receipt=%+v admitted=%+v err=%v", receipt, admitted, err)
	}
	events, err := session.DrainEvents(2)
	if err != nil || len(events) != 2 || events[0].Transaction != 2 || events[1].Transaction != 3 {
		t.Fatalf("rebased transaction events: %+v, %v", events, err)
	}
	frameOutput, err := session.DrainCellFrame()
	if err != nil || frameOutput.Transaction != frameReceipt.Transaction {
		t.Fatalf("rebased transaction frame: %+v, %v", frameOutput, err)
	}
}

func TestPreparedReconciliationRebasesAfterDirectAdmission(t *testing.T) {
	tests := []struct {
		name   string
		admit  func(*Session) (CommitReceipt, error)
		queued bool
	}{
		{
			name: "semantic",
			admit: func(session *Session) (CommitReceipt, error) {
				batch, err := EncodeMutationBatch(MutationBatch{
					Revision: NativeProtocolVersion,
					Operations: []Mutation{{
						Kind:        MutationTagCommit,
						Transaction: 1,
					}},
				})
				if err != nil {
					return CommitReceipt{}, err
				}
				return session.Submit(batch)
			},
		},
		{
			name: "cell frame",
			admit: func(session *Session) (CommitReceipt, error) {
				frame, err := EncodeCellFrame(oneCellFrame(1))
				if err != nil {
					return CommitReceipt{}, err
				}
				return session.SubmitCellFrame(frame)
			},
			queued: true,
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			runtimeOwner, err := NewRuntime()
			if err != nil {
				t.Fatalf("new runtime: %v", err)
			}
			t.Cleanup(func() { _ = runtimeOwner.Close() })
			session, err := runtimeOwner.OpenSession(4, 2)
			if err != nil {
				t.Fatalf("open session: %v", err)
			}
			t.Cleanup(func() { _ = session.Close() })
			reconciler, err := NewReconcilerForSession(session)
			if err != nil {
				t.Fatalf("new reconciler: %v", err)
			}
			prepared, err := reconciler.Reconcile(Text("prepared"))
			if err != nil || prepared.Transaction != 1 {
				t.Fatalf("prepare reconciled tree: %+v, %v", prepared, err)
			}
			direct, err := test.admit(session)
			if err != nil || !direct.Accepted || direct.Transaction != 1 {
				t.Fatalf("direct admission: %+v, %v", direct, err)
			}
			receipt, admitted, err := reconciler.SubmitPrepared(prepared)
			if err != nil || !receipt.Accepted || receipt.Transaction != 2 {
				t.Fatalf("rebased prepared admission: receipt=%+v admitted=%+v err=%v", receipt, admitted, err)
			}
			if admitted.Transaction != receipt.Transaction || len(admitted.Batch.Operations) == 0 || admitted.Batch.Operations[len(admitted.Batch.Operations)-1].Transaction != receipt.Transaction {
				t.Fatalf("rebased result transaction: receipt=%+v admitted=%+v", receipt, admitted)
			}
			expected, err := EncodeMutationBatch(admitted.Batch)
			if err != nil || !bytes.Equal(admitted.Encoded, expected) || !bytes.Equal(admitted.Bytes, expected) {
				t.Fatalf("rebased result bytes: encoded=%x bytes=%x expected=%x err=%v", admitted.Encoded, admitted.Bytes, expected, err)
			}
			events, err := session.DrainEvents(2)
			if err != nil || len(events) != 2 || events[0].Transaction != 1 || events[1].Transaction != 2 {
				t.Fatalf("direct/rebased events: %+v, %v", events, err)
			}
			if test.queued {
				frame, err := session.DrainCellFrame()
				if err != nil || frame.Transaction != direct.Transaction {
					t.Fatalf("direct frame provenance: %+v, %v", frame, err)
				}
			}
		})
	}
}

func TestConcurrentPreparedAndTcellSubmissionsRemainOrdered(t *testing.T) {
	screen := simulationScreen(t, 4, 2)
	runtimeOwner, err := NewRuntime()
	if err != nil {
		t.Fatalf("new runtime: %v", err)
	}
	t.Cleanup(func() { _ = runtimeOwner.Close() })
	session, err := runtimeOwner.OpenSession(4, 2)
	if err != nil {
		t.Fatalf("open session: %v", err)
	}
	t.Cleanup(func() { _ = session.Close() })
	reconciler, err := NewReconcilerForSession(session)
	if err != nil {
		t.Fatalf("new reconciler: %v", err)
	}
	adapter, err := NewTcellScreenAdapter(screen, session)
	if err != nil {
		t.Fatalf("new adapter: %v", err)
	}
	prepared, err := reconciler.Reconcile(Text("concurrent"))
	if err != nil || prepared.Transaction != 1 {
		t.Fatalf("prepare reconciled tree: %+v, %v", prepared, err)
	}
	start := make(chan struct{})
	type tcellResult struct {
		receipt CommitReceipt
		frame   TcellFrame
		err     error
	}
	type nativeResult struct {
		receipt  CommitReceipt
		admitted ReconcileResult
		err      error
	}
	tcellDone := make(chan tcellResult, 1)
	nativeDone := make(chan nativeResult, 1)
	go func() {
		<-start
		receipt, frame, commitErr := adapter.Commit()
		tcellDone <- tcellResult{receipt: receipt, frame: frame, err: commitErr}
	}()
	go func() {
		<-start
		receipt, admitted, submitErr := reconciler.SubmitPrepared(prepared)
		nativeDone <- nativeResult{receipt: receipt, admitted: admitted, err: submitErr}
	}()
	close(start)
	tcell := <-tcellDone
	if tcell.err != nil || !tcell.receipt.Accepted || tcell.receipt.Transaction == 0 || tcell.frame.FrameID != tcell.receipt.Transaction {
		t.Fatalf("concurrent tcell commit: %+v, %v", tcell, tcell.err)
	}
	native := <-nativeDone
	if native.err != nil {
		t.Fatalf("concurrent prepared commit: %v", native.err)
	}
	if !native.receipt.Accepted || native.receipt.Transaction != native.admitted.Transaction {
		t.Fatalf("concurrent prepared provenance: receipt=%+v admitted=%+v", native.receipt, native.admitted)
	}
	events, err := session.DrainEvents(2)
	if err != nil || len(events) != 2 || events[0].Transaction == 0 || events[1].Transaction <= events[0].Transaction {
		t.Fatalf("concurrent transaction events: %+v, %v", events, err)
	}
	frameOutput, err := session.DrainCellFrame()
	if err != nil || frameOutput.Transaction != tcell.receipt.Transaction {
		t.Fatalf("concurrent transaction frame: %+v, %v", frameOutput, err)
	}
}

func TestShowCursorAndSetCursorKeepFrameStateValidDuringInterleave(t *testing.T) {
	screen := simulationScreen(t, 3, 2)
	adapter, err := NewTcellScreenAdapter(screen, nil)
	if err != nil {
		t.Fatalf("new adapter: %v", err)
	}
	if err := adapter.ShowCursor(1, 1); err != nil {
		t.Fatalf("show cursor: %v", err)
	}
	start := make(chan struct{})
	var wait sync.WaitGroup
	wait.Add(2)
	var invalid error
	go func() {
		defer wait.Done()
		<-start
		invalid = adapter.ShowCursor(3, 1)
	}()
	go func() {
		defer wait.Done()
		<-start
		for index := 0; index < 64; index++ {
			frame, captureErr := adapter.Capture()
			if captureErr != nil || frame.Cursor == nil || frame.Cursor.Column >= frame.Columns || frame.Cursor.Row >= frame.Rows {
				t.Errorf("invalid concurrent cursor frame: %+v, %v", frame.Cursor, captureErr)
				return
			}
		}
	}()
	close(start)
	wait.Wait()
	if invalid == nil {
		t.Fatal("out-of-bounds cursor update was accepted")
	}
	frame, err := adapter.Capture()
	if err != nil || frame.Cursor == nil || frame.Cursor.Column != 1 || frame.Cursor.Row != 1 {
		t.Fatalf("failed cursor update poisoned state: %+v, %v", frame.Cursor, err)
	}
	if err := adapter.SetCursor(99, 99, false); err != nil {
		t.Fatalf("hidden cursor normalization: %v", err)
	}
	frame, err = adapter.Capture()
	if err != nil || frame.Cursor == nil || frame.Cursor.Column != 0 || frame.Cursor.Row != 0 || frame.Cursor.Visible {
		t.Fatalf("hidden cursor was not normalized: %+v, %v", frame.Cursor, err)
	}
}

func sceneBatchWithTransaction(sessionID, transaction uint64) []byte {
	batch := sceneBatch(sessionID)
	putNativeU64(batch[143:], transaction)
	return batch
}

func TestTcellScreenAdapterCommitsOneCoarseFrameThroughCABI(t *testing.T) {
	screen := simulationScreen(t, 4, 2)
	screen.SetContent(0, 0, 'o', nil, tcell.StyleDefault)
	runtimeOwner, err := NewRuntime()
	if err != nil {
		t.Fatalf("new runtime: %v", err)
	}
	t.Cleanup(func() { _ = runtimeOwner.Close() })
	session, err := runtimeOwner.OpenSession(4, 2)
	if err != nil {
		t.Fatalf("open session: %v", err)
	}
	t.Cleanup(func() { _ = session.Close() })
	adapter, err := NewTcellScreenAdapter(screen, session)
	if err != nil {
		t.Fatalf("new adapter: %v", err)
	}
	if err := adapter.ShowCursor(1, 0); err != nil {
		t.Fatalf("show cursor: %v", err)
	}
	adapter.SetSceneRevision(9)
	receipt, frame, err := adapter.Commit()
	if err != nil {
		t.Fatalf("commit: %v", err)
	}
	if !receipt.Accepted || receipt.Transaction != 1 || frame.FrameID != 1 || frame.SceneRevision != 9 {
		t.Fatalf("unexpected commit: receipt=%+v frame=%+v", receipt, frame)
	}
	events, err := session.DrainEvents(1)
	if err != nil || len(events) != 1 || events[0].Transaction != 1 || events[0].Columns != 4 || events[0].Rows != 2 {
		t.Fatalf("unexpected frame event: %+v, %v", events, err)
	}
	output, err := session.DrainCellFrame()
	if err != nil {
		t.Fatalf("drain frame: %v", err)
	}
	if output.Transaction != 1 || len(output.Bytes) == 0 {
		t.Fatalf("unexpected drained frame: %+v", output)
	}
	decoded, err := DecodeCellFrame(output.Bytes)
	if err != nil {
		t.Fatalf("decode drained frame: %v", err)
	}
	if !sameTcellFrame(decoded, frame) {
		t.Fatalf("drained frame differs: got=%+v want=%+v", decoded, frame)
	}
}

func sameTcellFrame(left, right TcellFrame) bool {
	if left.FrameID != right.FrameID || left.SceneRevision != right.SceneRevision || left.Columns != right.Columns || left.Rows != right.Rows || left.UnicodeProfileHash != right.UnicodeProfileHash || len(left.Cells) != len(right.Cells) {
		return false
	}
	if (left.Cursor == nil) != (right.Cursor == nil) {
		return false
	}
	if left.Cursor != nil && *left.Cursor != *right.Cursor {
		return false
	}
	for index := range left.Cells {
		if left.Cells[index] != right.Cells[index] {
			return false
		}
	}
	return true
}
