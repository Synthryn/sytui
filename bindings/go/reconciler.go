package sytui

import (
	"bytes"
	"fmt"
	"reflect"
	"strings"
)

// NewReconciler creates a pure Go reconciler. Use NewReconcilerForSession when
// batches should be submitted through the cgo session.
func NewReconciler(options ...ReconcilerOptions) (*Reconciler, error) {
	return newReconciler(nil, options...)
}

// NewReconcilerForSession creates a reconciler that can submit its batches to
// the supplied native session.
func NewReconcilerForSession(session *Session, options ...ReconcilerOptions) (*Reconciler, error) {
	return newReconciler(session, options...)
}

func newReconciler(session *Session, options ...ReconcilerOptions) (*Reconciler, error) {
	if len(options) > 1 {
		return nil, fmt.Errorf("%w: one options value is allowed", ErrInvalidNode)
	}
	var selected ReconcilerOptions
	if len(options) == 1 {
		selected = options[0]
	}
	if selected.Session != nil && session != nil && selected.Session != session {
		return nil, fmt.Errorf("%w: session was supplied twice", ErrInvalidNode)
	}
	if session == nil {
		session = selected.Session
	}
	sessionID := selected.SessionID
	if session != nil {
		var err error
		actualID, err := session.SessionID()
		if err != nil {
			return nil, err
		}
		if sessionID != 0 && sessionID != actualID {
			return nil, fmt.Errorf("%w: session ID %d does not match native session %d", ErrInvalidNode, sessionID, actualID)
		}
		sessionID = actualID
	}
	if sessionID == 0 {
		sessionID = 1
	}
	maxNodes := selected.MaxNodes
	if maxNodes == 0 {
		maxNodes = 65_536
	}
	maxDrafts := selected.MaxDrafts
	if maxDrafts == 0 {
		maxDrafts = maxNodes
	}
	if maxNodes < 1 || maxNodes > 65_536 || maxDrafts < 1 || maxDrafts > 65_536 {
		return nil, fmt.Errorf("%w: node and draft limits must be between 1 and 65536", ErrInvalidNode)
	}
	callbacks := selected.Callbacks
	ownsCallbacks := false
	if callbacks == nil {
		if session != nil {
			callbacks = session.Callbacks()
		}
		if callbacks == nil {
			var err error
			callbacks, err = NewCallbackRegistry()
			if err != nil {
				return nil, err
			}
			ownsCallbacks = true
		}
	}
	return &Reconciler{
		session:          session,
		sessionID:        sessionID,
		maxNodes:         maxNodes,
		maxDrafts:        maxDrafts,
		callbacks:        callbacks,
		ownsCallbacks:    ownsCallbacks,
		callbackBindings: make(map[string]*reconcilerCallback),
		records:          make(map[string]retainedNode),
		nextNode:         1,
		nextGeneration:   1,
		nextTransaction:  1,
	}, nil
}

// Reconcile evaluates one tree and returns an atomic batch. Session-bound
// reconcilers retain it as a preparation until Submit or SubmitPrepared;
// standalone reconcilers acknowledge it immediately.
func (r *Reconciler) Reconcile(root Node) (ReconcileResult, error) {
	if r == nil || r.disposed {
		return ReconcileResult{}, ErrReconcilerClosed
	}
	transaction := r.nextTransaction
	if r.session != nil {
		if r.pending != nil {
			// Keep a prepared transaction retryable; allocating another ID would
			// make SubmitPrepared unable to acknowledge the same preparation.
			transaction = r.pending.transaction
		} else {
			var err error
			transaction, err = r.session.allocateTransaction()
			if err != nil {
				return ReconcileResult{}, err
			}
		}
	}
	allocation := struct {
		node, generation, transaction uint64
	}{r.nextNode, r.nextGeneration, transaction}
	reconciliations := r.lastStats.Reconciliations
	if r.pending != nil && r.pending.stats.Reconciliations > reconciliations {
		reconciliations = r.pending.stats.Reconciliations
	}
	stats := ReconcileStats{Reconciliations: reconciliations + 1}
	next := make(map[string]retainedNode)
	order := make([]string, 0)
	if err := r.visit(root, "root", "", true, next, &order, &allocation, &stats); err != nil {
		return ReconcileResult{}, err
	}
	if len(next) > r.maxNodes {
		return ReconcileResult{}, fmt.Errorf("%w: %d nodes exceeds %d", ErrInvalidNode, len(next), r.maxNodes)
	}

	operations := make([]Mutation, 0, len(next)*2+1)
	r.emitRemovals(next, &operations, &stats)
	r.emitCreatesAndUpdates(next, order, &operations, &stats)
	r.emitOrder(next, order, &operations)
	operations = append(operations, Mutation{Kind: MutationTagCommit, Transaction: allocation.transaction})
	batch := MutationBatch{Revision: NativeProtocolVersion, Operations: operations}
	encoded, err := EncodeMutationBatch(batch)
	if err != nil {
		return ReconcileResult{}, err
	}
	handles := make(map[string]Handle, len(next))
	for identity, record := range next {
		handles[identity] = record.handle
	}
	result := ReconcileResult{
		Batch:       MutationBatch{Revision: batch.Revision, Operations: cloneMutations(batch.Operations)},
		Encoded:     append([]byte(nil), encoded...),
		Bytes:       append([]byte(nil), encoded...),
		Handles:     handles,
		Transaction: allocation.transaction,
		Stats:       stats,
	}
	prepared := &preparedReconcile{
		records:         next,
		order:           order,
		nextNode:        allocation.node,
		nextGeneration:  allocation.generation,
		nextTransaction: allocation.transaction + 1,
		transaction:     allocation.transaction,
		stats:           stats,
		batch:           MutationBatch{Revision: batch.Revision, Operations: cloneMutations(batch.Operations)},
		handles:         cloneHandles(handles),
		encoded:         append([]byte(nil), encoded...),
	}
	if r.session != nil {
		// A session-bound render is only a preparation. Native identity must not
		// advance until Submit acknowledges these exact bytes.
		r.pending = prepared
		return result, nil
	}
	r.records = next
	r.order = order
	r.nextNode = allocation.node
	r.nextGeneration = allocation.generation
	r.nextTransaction = allocation.transaction + 1
	r.lastStats = stats
	r.syncCallbacks(r.records)
	return result, nil
}

// Render evaluates a stateful component before reconciling its output.
func (r *Reconciler) Render(component Component, state State) (ReconcileResult, error) {
	if component.Name == "" || component.Render == nil {
		return ReconcileResult{}, fmt.Errorf("%w: component requires a name and renderer", ErrInvalidNode)
	}
	root := component.Render(state)
	root.Component = component.Name
	return r.Reconcile(root)
}

// Submit reconciles and submits one tree through the configured native session.
func (r *Reconciler) Submit(root Node) (CommitReceipt, ReconcileResult, error) {
	if r == nil || r.session == nil {
		return CommitReceipt{}, ReconcileResult{}, ErrNoSession
	}
	result, err := r.Reconcile(root)
	if err != nil {
		return CommitReceipt{}, ReconcileResult{}, err
	}
	receipt, admitted, err := r.SubmitPrepared(result)
	if err != nil {
		return CommitReceipt{}, ReconcileResult{}, err
	}
	return receipt, admitted, nil
}

// SubmitPrepared submits the latest session-bound preparation and returns the
// batch actually admitted by the native session. If another session writer has
// advanced the transaction baseline, the final commit is rebased while
// holding the session admission lock.
func (r *Reconciler) SubmitPrepared(result ReconcileResult) (CommitReceipt, ReconcileResult, error) {
	if r == nil || r.session == nil {
		return CommitReceipt{}, ReconcileResult{}, ErrNoSession
	}
	if r.pending == nil || result.Transaction != r.pending.transaction ||
		!bytes.Equal(result.Encoded, r.pending.encoded) || !bytes.Equal(result.Bytes, r.pending.encoded) {
		return CommitReceipt{}, ReconcileResult{}, ErrPreparedStale
	}
	prepared := r.pending
	var admittedBatch MutationBatch
	var admittedEncoded []byte
	receipt, err := r.session.submitBuilt(prepared.transaction, false, func(transaction uint64) ([]byte, error) {
		var encodeErr error
		admittedBatch, admittedEncoded, encodeErr = mutationBatchAtTransaction(prepared.batch, transaction)
		return admittedEncoded, encodeErr
	})
	if err != nil {
		return CommitReceipt{}, ReconcileResult{}, err
	}
	if !receipt.Accepted {
		return receipt, result, nil
	}
	r.records, r.order = prepared.records, prepared.order
	r.nextNode, r.nextGeneration = prepared.nextNode, prepared.nextGeneration
	r.nextTransaction, r.lastStats = prepared.nextTransaction, prepared.stats
	r.pending = nil
	r.syncCallbacks(r.records)
	return receipt, ReconcileResult{
		Batch:       MutationBatch{Revision: admittedBatch.Revision, Operations: cloneMutations(admittedBatch.Operations)},
		Encoded:     append([]byte(nil), admittedEncoded...),
		Bytes:       append([]byte(nil), admittedEncoded...),
		Handles:     cloneHandles(prepared.handles),
		Transaction: receipt.Transaction,
		Stats:       prepared.stats,
	}, nil
}

// Dispose emits one final deletion batch and rejects later reconciliation.
func (r *Reconciler) Dispose() (ReconcileResult, error) {
	if r == nil {
		return ReconcileResult{}, ErrReconcilerClosed
	}
	if r.disposal != nil {
		return *r.disposal, nil
	}
	if r.session != nil {
		return ReconcileResult{}, ErrSessionBound
	}
	operations := make([]Mutation, 0, 2)
	if root, ok := r.records["root"]; ok {
		operations = append(operations, Mutation{Kind: MutationTagDelete, Handle: root.handle})
	}
	operations = append(operations, Mutation{Kind: MutationTagCommit, Transaction: r.nextTransaction})
	batch := MutationBatch{Revision: NativeProtocolVersion, Operations: operations}
	encoded, err := EncodeMutationBatch(batch)
	if err != nil {
		return ReconcileResult{}, err
	}
	result := ReconcileResult{
		Batch:       batch,
		Encoded:     append([]byte(nil), encoded...),
		Bytes:       append([]byte(nil), encoded...),
		Handles:     map[string]Handle{},
		Transaction: r.nextTransaction,
		Stats:       ReconcileStats{Reconciliations: r.lastStats.Reconciliations + 1},
	}
	r.disposed = true
	r.records = map[string]retainedNode{}
	r.order = nil
	r.nextTransaction++
	r.disposal = &result
	if r.ownsCallbacks {
		_ = r.callbacks.Close()
	}
	return result, nil
}

func (r *Reconciler) visit(node Node, identity, parent string, parentSurvives bool, next map[string]retainedNode, order *[]string, allocation *struct{ node, generation, transaction uint64 }, stats *ReconcileStats) error {
	stats.DraftLookups++
	if stats.DraftLookups > r.maxDrafts {
		return ErrDraftLimit
	}
	if node.Kind == "" {
		return fmt.Errorf("%w: node %q has no kind", ErrInvalidNode, identity)
	}
	switch node.Kind {
	case KindView, KindText, KindInput, KindCustomPaint:
	default:
		return fmt.Errorf("%w: unsupported node kind %q", ErrInvalidNode, node.Kind)
	}
	if (node.Kind == KindText || node.Kind == KindInput) && len(node.Children) != 0 {
		return fmt.Errorf("%w: %s nodes cannot contain children", ErrInvalidNode, node.Kind)
	}
	if err := validateText(node.StyleClasses); err != nil {
		return fmt.Errorf("%w: style classes: %v", ErrInvalidNode, err)
	}
	if err := validateNodeValues(node.Properties); err != nil {
		return fmt.Errorf("%w: properties: %v", ErrInvalidNode, err)
	}
	if err := validateNodeValues(node.Styles); err != nil {
		return fmt.Errorf("%w: styles: %v", ErrInvalidNode, err)
	}
	previous, hadPrevious := r.records[identity]
	customPaint := cloneCustomPaint(node.CustomPaint)
	if node.Kind == KindCustomPaint {
		if customPaint == nil && !hadPrevious {
			return fmt.Errorf("%w: custom-paint nodes require a typed declaration", ErrInvalidNode)
		}
		if customPaint != nil {
			if err := validateCustomPaint(*customPaint); err != nil {
				return err
			}
		}
	}
	survives := parentSurvives && hadPrevious && previous.kind == node.Kind && previous.component == node.Component
	if survives {
		stats.Reused++
	} else {
		stats.Visited++
	}
	callbackToken := node.CallbackToken
	if binding := r.callbackBindings[identity]; binding != nil {
		callbackToken = binding.handle.Token()
	}
	record := retainedNode{
		kind:          node.Kind,
		component:     node.Component,
		text:          nodeText(node),
		styleClasses:  node.StyleClasses,
		properties:    clonePropertyValues(node.Properties),
		styles:        clonePropertyValues(node.Styles),
		callbackToken: callbackToken,
		customPaint:   customPaint,
		forceCell:     node.ForceCell,
		parent:        parent,
	}
	if survives {
		record.handle = previous.handle
	} else {
		generation := allocation.generation
		if hadPrevious && previous.handle.Generation >= generation {
			generation = previous.handle.Generation + 1
		}
		if allocation.node == 0 || allocation.generation == 0 || generation == 0 {
			return fmt.Errorf("%w: handle allocation exhausted", ErrInvalidNode)
		}
		record.handle = Handle{Session: r.sessionID, Node: allocation.node, Generation: generation}
		allocation.node++
		allocation.generation = generation + 1
	}
	next[identity] = record
	*order = append(*order, identity)

	children := node.Children
	if node.ForceCell && customPaint != nil && len(children) == 0 {
		if fallback, ok := cellFallbackNode(*customPaint); ok {
			children = []Node{fallback}
		}
	}
	seenKeys := make(map[string]struct{}, len(children))
	childIDs := make([]string, 0, len(children))
	for index, child := range children {
		if child.Key != "" {
			if _, exists := seenKeys[child.Key]; exists {
				return fmt.Errorf("%w: %q under %q", ErrDuplicateKey, child.Key, identity)
			}
			seenKeys[child.Key] = struct{}{}
		}
		childID := childIdentity(identity, child.Key, index)
		if _, exists := next[childID]; exists {
			return fmt.Errorf("%w: ambiguous identity %q", ErrInvalidNode, childID)
		}
		childIDs = append(childIDs, childID)
		if err := r.visit(child, childID, identity, survives, next, order, allocation, stats); err != nil {
			return err
		}
	}
	record.children = childIDs
	next[identity] = record
	return nil
}

func cellFallbackNode(value CustomPaintNode) (Node, bool) {
	if value.Fallback == nil || value.Fallback.Kind != PaintFallbackCell || value.Fallback.Cell == nil {
		return Node{}, false
	}
	if value.Fallback.Cell.Kind == FallbackText {
		return Text(value.Fallback.Cell.Text), true
	}
	return Text(" "), true
}

func nodeText(node Node) string {
	if node.Kind == KindText || node.Kind == KindInput {
		return node.Text
	}
	return ""
}

func childIdentity(parent, key string, index int) string {
	if key == "" {
		return fmt.Sprintf("%s/index:%d", parent, index)
	}
	return parent + "/key:" + encodeComponent(key)
}

func encodeComponent(value string) string {
	const hex = "0123456789ABCDEF"
	var encoded strings.Builder
	encoded.Grow(len(value))
	for index := 0; index < len(value); index++ {
		valueByte := value[index]
		if (valueByte >= 'a' && valueByte <= 'z') || (valueByte >= 'A' && valueByte <= 'Z') ||
			(valueByte >= '0' && valueByte <= '9') || strings.ContainsRune("-_.!~*'()", rune(valueByte)) {
			encoded.WriteByte(valueByte)
			continue
		}
		encoded.WriteByte('%')
		encoded.WriteByte(hex[valueByte>>4])
		encoded.WriteByte(hex[valueByte&0x0f])
	}
	return encoded.String()
}

func sameHandle(left, right Handle) bool { return left == right }

func (r *Reconciler) emitRemovals(next map[string]retainedNode, operations *[]Mutation, stats *ReconcileStats) {
	removed := make(map[string]bool)
	for _, identity := range r.order {
		if _, exists := next[identity]; !exists {
			removed[identity] = true
		}
	}
	for _, identity := range r.order {
		previous, exists := r.records[identity]
		if !exists || !removed[identity] || r.hasRemovedAncestor(previous, removed, next) {
			continue
		}
		*operations = append(*operations, Mutation{Kind: MutationTagDelete, Handle: previous.handle})
		stats.Removed++
	}
	for _, identity := range r.order {
		previous, exists := r.records[identity]
		nextRecord, stillThere := next[identity]
		if !exists || !stillThere || sameHandle(previous.handle, nextRecord.handle) || r.hasReplacedAncestor(previous, next) {
			continue
		}
		*operations = append(*operations, Mutation{Kind: MutationTagDelete, Handle: previous.handle})
		stats.Removed++
	}
}

func (r *Reconciler) hasRemovedAncestor(previous retainedNode, removed map[string]bool, next map[string]retainedNode) bool {
	parent := previous.parent
	for parent != "" {
		ancestor, exists := r.records[parent]
		if !exists || removed[parent] {
			return true
		}
		nextAncestor, survives := next[parent]
		if !survives || !sameHandle(ancestor.handle, nextAncestor.handle) {
			return true
		}
		parent = ancestor.parent
	}
	return false
}

func (r *Reconciler) hasReplacedAncestor(previous retainedNode, next map[string]retainedNode) bool {
	parent := previous.parent
	for parent != "" {
		ancestor, exists := r.records[parent]
		nextAncestor, survives := next[parent]
		if !exists || !survives || !sameHandle(ancestor.handle, nextAncestor.handle) {
			return true
		}
		parent = ancestor.parent
	}
	return false
}

func (r *Reconciler) emitCreatesAndUpdates(next map[string]retainedNode, order []string, operations *[]Mutation, stats *ReconcileStats) {
	for _, identity := range order {
		nextRecord := next[identity]
		previous, existed := r.records[identity]
		if !existed || !sameHandle(previous.handle, nextRecord.handle) {
			stats.Created++
			if identity == "root" {
				*operations = append(*operations, Mutation{Kind: MutationTagCreateRoot, Handle: nextRecord.handle})
				if nextRecord.text != "" {
					*operations = append(*operations, Mutation{Kind: MutationTagSetText, Handle: nextRecord.handle, Text: nextRecord.text})
				}
			} else if nextRecord.kind == KindText || nextRecord.kind == KindInput {
				parent := next[nextRecord.parent]
				*operations = append(*operations, Mutation{Kind: MutationTagCreateText, Handle: nextRecord.handle, Parent: parent.handle, Text: nextRecord.text})
			} else {
				parent := next[nextRecord.parent]
				*operations = append(*operations, Mutation{Kind: MutationTagCreateView, Handle: nextRecord.handle, Parent: parent.handle})
			}
			if nextRecord.styleClasses != "" {
				*operations = append(*operations, Mutation{Kind: MutationTagSetStyleClasses, Handle: nextRecord.handle, StyleClasses: nextRecord.styleClasses})
			}
			emitNodeValues(nextRecord, nil, operations)
			if nextRecord.callbackToken != 0 {
				*operations = append(*operations, Mutation{Kind: MutationTagCallback, Handle: nextRecord.handle, Token: nextRecord.callbackToken})
			}
			if nextPaint := customPaintForHost(nextRecord); nextPaint != nil {
				*operations = append(*operations, Mutation{Kind: MutationTagSetCustomPaint, Handle: nextRecord.handle, CustomPaint: nextPaint})
			}
			continue
		}
		stats.Updated++
		if (nextRecord.kind == KindText || nextRecord.kind == KindInput) && previous.text != nextRecord.text {
			*operations = append(*operations, Mutation{Kind: MutationTagSetText, Handle: nextRecord.handle, Text: nextRecord.text})
		}
		if previous.styleClasses != nextRecord.styleClasses {
			*operations = append(*operations, Mutation{Kind: MutationTagSetStyleClasses, Handle: nextRecord.handle, StyleClasses: nextRecord.styleClasses})
		}
		emitNodeValues(nextRecord, &previous, operations)
		if nextRecord.callbackToken != 0 && nextRecord.callbackToken != previous.callbackToken {
			*operations = append(*operations, Mutation{Kind: MutationTagCallback, Handle: nextRecord.handle, Token: nextRecord.callbackToken})
		}
		if nextRecord.kind == KindCustomPaint {
			previousPaint, nextPaint := customPaintForHost(previous), customPaintForHost(nextRecord)
			if !reflect.DeepEqual(previousPaint, nextPaint) {
				*operations = append(*operations, Mutation{Kind: MutationTagSetCustomPaint, Handle: nextRecord.handle, CustomPaint: nextPaint})
			}
		}
	}
}

func emitNodeValues(node retainedNode, previous *retainedNode, operations *[]Mutation) {
	for _, name := range sortedPropertyNames(node.styles) {
		*operations = append(*operations, Mutation{
			Kind: MutationTagSetStyle, Handle: node.handle, Name: name, Value: node.styles[name],
		})
	}
	if previous != nil {
		for _, name := range sortedPropertyNames(previous.styles) {
			if _, exists := node.styles[name]; !exists {
				*operations = append(*operations, Mutation{Kind: MutationTagRemoveStyle, Handle: node.handle, Name: name})
			}
		}
	}
	for _, name := range sortedPropertyNames(node.properties) {
		*operations = append(*operations, Mutation{
			Kind: MutationTagSetProperty, Handle: node.handle, Name: name, Value: node.properties[name],
		})
	}
	if previous != nil {
		for _, name := range sortedPropertyNames(previous.properties) {
			if _, exists := node.properties[name]; !exists {
				*operations = append(*operations, Mutation{Kind: MutationTagRemoveProperty, Handle: node.handle, Name: name})
			}
		}
	}
}

func customPaintForHost(record retainedNode) *CustomPaintNode {
	if record.kind != KindCustomPaint || record.forceCell || record.customPaint == nil {
		return nil
	}
	return record.customPaint
}

func (r *Reconciler) emitOrder(next map[string]retainedNode, order []string, operations *[]Mutation) {
	for _, identity := range order {
		parent := next[identity]
		if len(parent.children) == 0 {
			continue
		}
		current := r.currentChildren(identity, parent, next)
		for index, childID := range parent.children {
			child := next[childID]
			if index < len(current) && current[index] == child.handle {
				continue
			}
			if index >= len(current) {
				*operations = append(*operations, Mutation{Kind: MutationTagAppend, Parent: parent.handle, Child: child.handle})
				current = append(current, child.handle)
				continue
			}
			before := current[index]
			*operations = append(*operations, Mutation{Kind: MutationTagInsertBefore, Parent: parent.handle, Child: child.handle, Before: before})
			current = moveBefore(current, child.handle, before)
		}
	}
}

func (r *Reconciler) currentChildren(identity string, parent retainedNode, next map[string]retainedNode) []Handle {
	previous, exists := r.records[identity]
	if !exists || !sameHandle(previous.handle, parent.handle) {
		return nil
	}
	children := make([]Handle, 0, len(previous.children))
	seen := make(map[Handle]bool)
	for _, childID := range previous.children {
		oldChild, oldExists := r.records[childID]
		newChild, newExists := next[childID]
		if oldExists && newExists && sameHandle(oldChild.handle, newChild.handle) && !seen[oldChild.handle] {
			children = append(children, oldChild.handle)
			seen[oldChild.handle] = true
		}
	}
	return children
}

func indexOfHandle(handles []Handle, target Handle) int {
	for index, handle := range handles {
		if handle == target {
			return index
		}
	}
	return -1
}

func moveBefore(handles []Handle, child, before Handle) []Handle {
	without := make([]Handle, 0, len(handles))
	for _, handle := range handles {
		if handle != child {
			without = append(without, handle)
		}
	}
	index := indexOfHandle(without, before)
	if index < 0 {
		return append(without, child)
	}
	without = append(without, Handle{})
	copy(without[index+1:], without[index:])
	without[index] = child
	return without
}
