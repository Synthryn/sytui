package sytui

import "encoding/binary"

const (
	// MaxCellFrameBytes is the maximum coarse frame buffer accepted by the C ABI.
	MaxCellFrameBytes         uint64 = NativeWireMaxBatchBytes
	maxTcellFrameCells               = 1_000_000
	maxTcellFrameTextBytes           = NativeWireMaxTextBytes
	cellFrameHeaderBytes             = 104
	cellFrameCellHeaderBytes         = 30
	cellFrameProfileHashBytes        = 64
	cellFrameRevisionMajor           = 0
	cellFrameRevisionMinor           = 2
)

// EncodeCellFrame serializes one complete snapshot into the bounded SYTC
// buffer consumed by Session.SubmitCellFrame.
func EncodeCellFrame(frame TcellFrame) ([]byte, error) {
	if frame.FrameID == 0 {
		return nil, cellFrameError("frame ID must be positive")
	}
	if err := frame.Validate(); err != nil {
		return nil, err
	}
	profileHash, err := normalizeCellFrameProfileHash(frame.UnicodeProfileHash)
	if err != nil {
		return nil, err
	}
	var textBytes uint64
	for _, cell := range frame.Cells {
		textBytes += uint64(len(cell.Text))
	}
	if uint64(cellFrameHeaderBytes)+uint64(len(frame.Cells))*cellFrameCellHeaderBytes+textBytes > MaxCellFrameBytes {
		return nil, cellFrameError("encoded frame exceeds the C ABI limit")
	}
	capacity := uint64(cellFrameHeaderBytes) + uint64(len(frame.Cells))*cellFrameCellHeaderBytes + textBytes
	if capacity > uint64(^uint(0)>>1) {
		return nil, cellFrameError("encoded frame exceeds the host allocation limit")
	}
	bytes := make([]byte, 0, int(capacity))
	bytes = append(bytes, 'S', 'Y', 'T', 'C')
	bytes = appendU16(bytes, cellFrameRevisionMajor)
	bytes = appendU16(bytes, cellFrameRevisionMinor)
	bytes = appendU64(bytes, frame.FrameID)
	bytes = appendU64(bytes, frame.SceneRevision)
	bytes = appendU16(bytes, frame.Columns)
	bytes = appendU16(bytes, frame.Rows)
	if frame.Cursor == nil {
		bytes = append(bytes, 0)
		bytes = appendU16(bytes, 0)
		bytes = appendU16(bytes, 0)
		bytes = append(bytes, 0, 1, 0)
	} else {
		bytes = append(bytes, 1)
		bytes = appendU16(bytes, frame.Cursor.Column)
		bytes = appendU16(bytes, frame.Cursor.Row)
		bytes = append(bytes, boolByte(frame.Cursor.Visible), cursorShapeTag(frame.Cursor.Shape), 0)
	}
	bytes = append(bytes, profileHash...)
	bytes = appendU32(bytes, uint32(len(frame.Cells)))
	for _, cell := range frame.Cells {
		bytes = append(bytes, byte(cell.Kind), cell.Width)
		bytes = appendU64(bytes, cell.Foreground)
		bytes = appendU64(bytes, cell.Background)
		bytes = appendU64(bytes, cell.Attributes)
		bytes = appendU32(bytes, uint32(len(cell.Text)))
		bytes = append(bytes, cell.Text...)
	}
	return bytes, nil
}

// EncodeTcellFrame is an explicit tcell-named alias for EncodeCellFrame.
func EncodeTcellFrame(frame TcellFrame) ([]byte, error) { return EncodeCellFrame(frame) }

// DecodeCellFrame validates and decodes a complete SYTC snapshot.
func DecodeCellFrame(bytes []byte) (TcellFrame, error) {
	if uint64(len(bytes)) > MaxCellFrameBytes {
		return TcellFrame{}, cellFrameError("encoded frame exceeds the C ABI limit")
	}
	reader := cellFrameReader{bytes: bytes}
	magic, err := reader.take(4)
	if err != nil || string(magic) != "SYTC" {
		return TcellFrame{}, cellFrameError("frame magic is not SYTC")
	}
	major, err := reader.u16()
	if err != nil {
		return TcellFrame{}, err
	}
	minor, err := reader.u16()
	if err != nil || major != cellFrameRevisionMajor || minor != cellFrameRevisionMinor {
		return TcellFrame{}, cellFrameError("frame revision is unsupported")
	}
	frame := TcellFrame{}
	if frame.FrameID, err = reader.u64(); err != nil {
		return TcellFrame{}, err
	}
	if frame.SceneRevision, err = reader.u64(); err != nil {
		return TcellFrame{}, err
	}
	if frame.Columns, err = reader.u16(); err != nil {
		return TcellFrame{}, err
	}
	if frame.Rows, err = reader.u16(); err != nil {
		return TcellFrame{}, err
	}
	cursorPresent, err := reader.u8()
	if err != nil {
		return TcellFrame{}, err
	}
	cursorColumn, err := reader.u16()
	if err != nil {
		return TcellFrame{}, err
	}
	cursorRow, err := reader.u16()
	if err != nil {
		return TcellFrame{}, err
	}
	cursorVisible, err := reader.u8()
	if err != nil {
		return TcellFrame{}, err
	}
	cursorShape, err := reader.u8()
	if err != nil {
		return TcellFrame{}, err
	}
	reserved, err := reader.u8()
	if err != nil || reserved != 0 || cursorPresent > 1 || cursorVisible > 1 || cursorShape > 2 {
		return TcellFrame{}, cellFrameError("cursor header is malformed")
	}
	if cursorPresent == 1 {
		frame.Cursor = &TcellCursor{
			Column:  cursorColumn,
			Row:     cursorRow,
			Visible: cursorVisible != 0,
			Shape:   cursorShapeValue(cursorShape),
		}
	}
	profileHash, err := reader.take(cellFrameProfileHashBytes)
	if err != nil {
		return TcellFrame{}, err
	}
	frame.UnicodeProfileHash = string(profileHash)
	cellCount, err := reader.u32()
	if err != nil {
		return TcellFrame{}, err
	}
	if cellCount > maxTcellFrameCells {
		return TcellFrame{}, cellFrameError("cell count exceeds the adapter limit")
	}
	if frame.Columns == 0 || frame.Rows == 0 || uint32(frame.Columns)*uint32(frame.Rows) != cellCount {
		return TcellFrame{}, cellFrameError("cell count does not match dimensions")
	}
	minimumCellBytes := uint64(cellCount) * cellFrameCellHeaderBytes
	if uint64(reader.remaining()) < minimumCellBytes {
		return TcellFrame{}, cellFrameError("frame does not contain all cell records")
	}
	frame.Cells = make([]TcellFrameCell, int(cellCount))
	for index := range frame.Cells {
		kind, kindErr := reader.u8()
		if kindErr != nil {
			return TcellFrame{}, kindErr
		}
		width, widthErr := reader.u8()
		if widthErr != nil {
			return TcellFrame{}, widthErr
		}
		cell := TcellFrameCell{Kind: TcellFrameCellKind(kind), Width: width}
		if cell.Foreground, err = reader.u64(); err != nil {
			return TcellFrame{}, err
		}
		if cell.Background, err = reader.u64(); err != nil {
			return TcellFrame{}, err
		}
		if cell.Attributes, err = reader.u64(); err != nil {
			return TcellFrame{}, err
		}
		textLength, textErr := reader.u32()
		if textErr != nil {
			return TcellFrame{}, textErr
		}
		text, textErr := reader.take(int(textLength))
		if textErr != nil {
			return TcellFrame{}, textErr
		}
		cell.Text = string(text)
		frame.Cells[index] = cell
	}
	if reader.remaining() != 0 {
		return TcellFrame{}, cellFrameError("frame has trailing bytes")
	}
	if err := frame.Validate(); err != nil {
		return TcellFrame{}, err
	}
	return frame, nil
}

// DecodeTcellFrame is an explicit tcell-named alias for DecodeCellFrame.
func DecodeTcellFrame(bytes []byte) (TcellFrame, error) { return DecodeCellFrame(bytes) }

type cellFrameReader struct {
	bytes  []byte
	offset int
}

func (reader *cellFrameReader) take(length int) ([]byte, error) {
	if length < 0 || reader.offset > len(reader.bytes)-length {
		return nil, cellFrameError("frame is truncated")
	}
	value := reader.bytes[reader.offset : reader.offset+length]
	reader.offset += length
	return value, nil
}

func (reader *cellFrameReader) u8() (byte, error) {
	value, err := reader.take(1)
	if err != nil {
		return 0, err
	}
	return value[0], nil
}

func (reader *cellFrameReader) u16() (uint16, error) {
	value, err := reader.take(2)
	if err != nil {
		return 0, err
	}
	return binary.LittleEndian.Uint16(value), nil
}

func (reader *cellFrameReader) u32() (uint32, error) {
	value, err := reader.take(4)
	if err != nil {
		return 0, err
	}
	return binary.LittleEndian.Uint32(value), nil
}

func (reader *cellFrameReader) u64() (uint64, error) {
	value, err := reader.take(8)
	if err != nil {
		return 0, err
	}
	return binary.LittleEndian.Uint64(value), nil
}

func (reader *cellFrameReader) remaining() int { return len(reader.bytes) - reader.offset }

func appendU16(bytes []byte, value uint16) []byte {
	var encoded [2]byte
	binary.LittleEndian.PutUint16(encoded[:], value)
	return append(bytes, encoded[:]...)
}

func appendU32(bytes []byte, value uint32) []byte {
	var encoded [4]byte
	binary.LittleEndian.PutUint32(encoded[:], value)
	return append(bytes, encoded[:]...)
}

func appendU64(bytes []byte, value uint64) []byte {
	var encoded [8]byte
	binary.LittleEndian.PutUint64(encoded[:], value)
	return append(bytes, encoded[:]...)
}

func boolByte(value bool) byte {
	if value {
		return 1
	}
	return 0
}

func cursorShapeTag(shape TcellCursorShape) byte {
	switch shape {
	case TcellCursorBar:
		return 0
	case TcellCursorUnderline:
		return 2
	default:
		return 1
	}
}

func cursorShapeValue(tag byte) TcellCursorShape {
	switch tag {
	case 0:
		return TcellCursorBar
	case 2:
		return TcellCursorUnderline
	default:
		return TcellCursorBlock
	}
}
