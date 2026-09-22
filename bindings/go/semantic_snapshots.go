package sytui

type SemanticSnapshot struct {
	Spec              SemanticSpec             `json:"spec"`
	SessionGeneration string                   `json:"sessionGeneration"`
	Revision          string                   `json:"revision"`
	FocusedNodeID     *string                  `json:"focusedNodeId"`
	Nodes             []SemanticNodeSnapshot   `json:"nodes"`
	TextualProjection []SemanticTextProjection `json:"textualProjection"`
	LiveUpdates       []SemanticLiveUpdate     `json:"liveUpdates"`
	FullResync        bool                     `json:"fullResync"`
}

type SemanticSpec struct {
	ContractID string `json:"contractId"`
	Revision   string `json:"revision"`
}

type SemanticNodeSnapshot struct {
	Actions       []string              `json:"actions"`
	Bounds        any                   `json:"bounds"`
	Description   *string               `json:"description"`
	ID            string                `json:"id"`
	Name          string                `json:"name"`
	ParentID      *string               `json:"parentId"`
	Redacted      bool                  `json:"redacted"`
	Relationships []string              `json:"relationships"`
	Role          string                `json:"role"`
	State         SemanticStateSnapshot `json:"state"`
	TextRange     *SemanticTextRange    `json:"textRange"`
	Value         *string               `json:"value"`
}

type SemanticStateSnapshot struct {
	Checked  *bool `json:"checked"`
	Disabled bool  `json:"disabled"`
	Expanded *bool `json:"expanded"`
	Selected bool  `json:"selected"`
}

type SemanticTextRange struct {
	Start uint32 `json:"start"`
	End   uint32 `json:"end"`
}

type SemanticTextProjection struct {
	NodeID string `json:"nodeId"`
	Order  uint32 `json:"order"`
	Text   string `json:"text"`
}

type SemanticLiveUpdate struct {
	NodeID     string `json:"nodeId"`
	Politeness string `json:"politeness"`
	Text       string `json:"text"`
}
