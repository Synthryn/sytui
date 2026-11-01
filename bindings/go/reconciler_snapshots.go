package sytui

import "sort"

// NewState creates a deterministic component state snapshot.
func NewState(revision uint64, values map[string]string) State {
	copyValues := make(map[string]string, len(values))
	for key, value := range values {
		copyValues[key] = value
	}
	return State{Revision: revision, Values: copyValues}
}

// Get returns a state value and whether it was present.
func (s State) Get(key string) (string, bool) {
	value, ok := s.Values[key]
	return value, ok
}

func clonePropertyValues(values map[string]PropertyValue) map[string]PropertyValue {
	if len(values) == 0 {
		return nil
	}
	copyValues := make(map[string]PropertyValue, len(values))
	for name, value := range values {
		copyValues[name] = clonePropertyValue(value)
	}
	return copyValues
}

func sortedPropertyNames(values map[string]PropertyValue) []string {
	names := make([]string, 0, len(values))
	for name := range values {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

func cloneCustomPaint(value *CustomPaintNode) *CustomPaintNode {
	if value == nil {
		return nil
	}
	copyValue := *value
	copyValue.Payload.Commands = append([]CustomPaintPathCommand(nil), value.Payload.Commands...)
	if value.Clip != nil {
		clip := *value.Clip
		copyValue.Clip = &clip
	}
	if value.Fallback != nil {
		fallback := *value.Fallback
		if value.Fallback.Cell != nil {
			cell := *value.Fallback.Cell
			fallback.Cell = &cell
		}
		copyValue.Fallback = &fallback
	}
	return &copyValue
}

func cloneMutation(operation Mutation) Mutation {
	copyOperation := operation
	if value, ok := operation.Value.(PropertyValue); ok {
		copyOperation.Value = clonePropertyValue(value)
	}
	copyOperation.CustomPaint = cloneCustomPaint(operation.CustomPaint)
	return copyOperation
}

func cloneMutations(operations []Mutation) []Mutation {
	copyOperations := make([]Mutation, len(operations))
	for index, operation := range operations {
		copyOperations[index] = cloneMutation(operation)
	}
	return copyOperations
}

func cloneHandles(handles map[string]Handle) map[string]Handle {
	copyHandles := make(map[string]Handle, len(handles))
	for identity, handle := range handles {
		copyHandles[identity] = handle
	}
	return copyHandles
}

func mutationBatchAtTransaction(batch MutationBatch, transaction uint64) (MutationBatch, []byte, error) {
	rebased := MutationBatch{Revision: batch.Revision, Operations: cloneMutations(batch.Operations)}
	if len(rebased.Operations) > 0 {
		rebased.Operations[len(rebased.Operations)-1].Transaction = transaction
	}
	encoded, err := EncodeMutationBatch(rebased)
	return rebased, encoded, err
}
