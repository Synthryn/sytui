package sytui

import (
	"fmt"
	"unicode"
	"unicode/utf8"
)

// Validate checks dimensions, complete row-major coverage, wide-cell
// continuations, cursor bounds, and bounded UTF-8 text.
func (frame TcellFrame) Validate() error {
	if frame.FrameID == 0 {
		return cellFrameError("frame ID must be positive")
	}
	if _, err := normalizeCellFrameProfileHash(frame.UnicodeProfileHash); err != nil {
		return err
	}
	columns, rows := int(frame.Columns), int(frame.Rows)
	if columns == 0 || rows == 0 {
		return cellFrameError("dimensions must be positive")
	}
	cellCount64 := uint64(frame.Columns) * uint64(frame.Rows)
	if cellCount64 > maxTcellFrameCells {
		return cellFrameError("cell count exceeds the adapter limit")
	}
	cellCount := int(cellCount64)
	if len(frame.Cells) != cellCount {
		return cellFrameError("cell count does not match dimensions")
	}
	if frame.Cursor != nil {
		if frame.Cursor.Shape != TcellCursorBar && frame.Cursor.Shape != TcellCursorBlock && frame.Cursor.Shape != TcellCursorUnderline {
			return cellFrameError("cursor shape is unsupported")
		}
		if int(frame.Cursor.Column) >= columns || int(frame.Cursor.Row) >= rows {
			return cellFrameError("cursor is outside the frame")
		}
	}

	var textBytes uint64
	wide := false
	for index, cell := range frame.Cells {
		column := index % columns
		if column == 0 {
			wide = false
		}
		if err := validateTcellText(cell.Text); err != nil {
			return err
		}
		textBytes += uint64(len(cell.Text))
		if textBytes > maxTcellFrameTextBytes {
			return cellFrameError("text exceeds the adapter limit")
		}
		switch cell.Kind {
		case TcellFrameCellEmpty:
			if wide || cell.Width != 1 || (cell.Text != "" && cell.Text != " ") {
				return cellFrameError("empty cell is malformed")
			}
		case TcellFrameCellHead:
			if wide || cell.Text == "" || (cell.Width != 1 && cell.Width != 2) {
				return cellFrameError("head cell is malformed")
			}
			if cell.Width == 2 {
				if column+1 >= columns {
					return cellFrameError("wide cell exceeds the frame row")
				}
				wide = true
			}
		case TcellFrameCellContinuation:
			if !wide || cell.Width != 0 || cell.Text != "" {
				return cellFrameError("continuation cell is malformed")
			}
			wide = false
		default:
			return cellFrameError("cell kind is unsupported")
		}
	}
	if wide {
		return cellFrameError("wide cell has no continuation")
	}
	return nil
}

// Cell returns one row-major cell and reports whether the coordinate is in
// bounds.
func (frame TcellFrame) Cell(row, column uint16) (TcellFrameCell, bool) {
	if row >= frame.Rows || column >= frame.Columns {
		return TcellFrameCell{}, false
	}
	index := int(row)*int(frame.Columns) + int(column)
	if index < 0 || index >= len(frame.Cells) {
		return TcellFrameCell{}, false
	}
	return frame.Cells[index], true
}

func cellFrameError(message string) error {
	return fmt.Errorf("%w: %s", ErrInvalidCellFrame, message)
}

func validateTcellText(value string) error {
	if len(value) > maxTcellFrameTextBytes {
		return cellFrameError("cell text exceeds the adapter limit")
	}
	if !utf8.ValidString(value) {
		return cellFrameError("cell text is not valid UTF-8")
	}
	for _, character := range value {
		if unicode.IsControl(character) {
			return cellFrameError("cell text contains a control character")
		}
	}
	return nil
}

func normalizeCellFrameProfileHash(value string) (string, error) {
	if value == "" {
		return DefaultUnicodeProfileHash, nil
	}
	if value != DefaultUnicodeProfileHash && value != CJKWideUnicodeProfileHash {
		return "", cellFrameError("Unicode profile hash is unsupported")
	}
	return value, nil
}
