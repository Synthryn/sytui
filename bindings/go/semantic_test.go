package sytui

import "testing"

func TestGeneratedSemanticProjectionMatchesRepresentativeContract(t *testing.T) {
	if SemanticContractRevision != "0.4" {
		t.Fatalf("semantic contract revision = %q", SemanticContractRevision)
	}
	if len(SemanticRoleValues) != len(SemanticRolePolicies) {
		t.Fatalf("role values and policies differ: %d/%d", len(SemanticRoleValues), len(SemanticRolePolicies))
	}
	if len(SemanticConformanceFixtures) < 10 {
		t.Fatalf("semantic fixture count = %d", len(SemanticConformanceFixtures))
	}

	fixtureIDs := make(map[string]struct{}, len(SemanticConformanceFixtures))
	for _, fixture := range SemanticConformanceFixtures {
		fixtureIDs[fixture.ID] = struct{}{}
		policy, ok := SemanticRolePolicies[fixture.Semantic.Role]
		if !ok || policy.Role != fixture.Semantic.Role {
			t.Fatalf("fixture %q has no matching policy for %q", fixture.ID, fixture.Semantic.Role)
		}
		if fixture.Semantic.Name == "" {
			t.Fatalf("fixture %q has no accessible name", fixture.ID)
		}
		if policy.PrimaryState != nil && stateValue(fixture.Semantic.State, *policy.PrimaryState) == nil {
			t.Fatalf("fixture %q omits primary state %q", fixture.ID, *policy.PrimaryState)
		}
		if !fixture.Disclosure.Cell || !fixture.Disclosure.NativeText || !fixture.Disclosure.Raster {
			t.Fatalf("fixture %q drops a disclosure plane", fixture.ID)
		}
	}
	for _, fixture := range SemanticConformanceFixtures {
		for _, relationship := range fixture.Semantic.Relationships {
			if _, ok := fixtureIDs[relationship]; !ok {
				t.Fatalf("fixture %q references missing fixture %q", fixture.ID, relationship)
			}
		}
	}
}

func stateValue(state SemanticConformanceState, key SemanticStateKey) *bool {
	switch key {
	case SemanticStateKeyChecked:
		return state.Checked
	case SemanticStateKeyDisabled:
		return &state.Disabled
	case SemanticStateKeyExpanded:
		return state.Expanded
	case SemanticStateKeySelected:
		return &state.Selected
	default:
		return nil
	}
}

