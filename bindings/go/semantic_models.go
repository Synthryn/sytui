package sytui

// CustomPaintSemanticRole identifies semantic metadata retained with paint.
type CustomPaintSemanticRole string

const (
	PaintGraphic      CustomPaintSemanticRole = "graphic"
	PaintSemanticText CustomPaintSemanticRole = "text"
	PaintStatus       CustomPaintSemanticRole = "status"
	PaintImage        CustomPaintSemanticRole = "image"
)

// CustomPaintSemantics is semantic metadata independent of visual pixels.
type CustomPaintSemantics struct {
	Role                      CustomPaintSemanticRole
	Label, Value, Description string
	HasValue, HasDescription  bool
}
