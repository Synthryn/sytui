package sytui

import (
	"errors"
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
	screen.ShowCursor(4, 1)

	adapter, err := NewTcellScreenAdapter(screen, nil)
	if err != nil {
		t.Fatalf("new adapter: %v", err)
	}
	frame, err := adapter.Capture()
	if err != nil {
		t.Fatalf("capture: %v", err)
	}
	if frame.Columns != 6 || frame.Rows != 2 || len(frame.Cells) != 12 {
		t.Fatalf("unexpected frame shape: %+v", frame)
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
	encoded, err := EncodeCellFrame(frameWithID(frame, 1))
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

func frameWithID(frame TcellFrame, id uint64) TcellFrame {
	frame.FrameID = id
	return frame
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
	if key.Kind != EventKey || key.Sequence != 1 || key.Key == "" || key.Text != "x" || key.Modifiers != 2 || !key.HasText {
		t.Fatalf("unexpected key event: %+v", key)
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
}

func TestTcellScreenAdapterCommitsOneCoarseFrameThroughCABI(t *testing.T) {
	screen := simulationScreen(t, 4, 2)
	screen.SetContent(0, 0, 'o', nil, tcell.StyleDefault)
	screen.ShowCursor(1, 0)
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
	if left.FrameID != right.FrameID || left.SceneRevision != right.SceneRevision || left.Columns != right.Columns || left.Rows != right.Rows || len(left.Cells) != len(right.Cells) {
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
