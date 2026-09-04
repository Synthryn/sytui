package sytui

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"
)

// NodeKind is the host kind understood by the small Go proof reconciler.
// Layout, style, and semantic projection remain Rust-owned.
type NodeKind string

const (
	KindView        NodeKind = "view"
	KindText        NodeKind = "text"
	KindInput       NodeKind = "input"
	KindCustomPaint NodeKind = "custom-paint"
)

var (
	ErrReconcilerClosed = errors.New("sytui: reconciler is closed")
	ErrDuplicateKey     = errors.New("sytui: duplicate sibling key")
	ErrInvalidNode      = errors.New("sytui: invalid node")
	ErrDraftLimit       = errors.New("sytui: reconciliation draft limit exceeded")
	ErrNoSession        = errors.New("sytui: reconciler has no session")
)

// Node is the intentionally small, host-neutral tree accepted by Reconciler.
// CallbackToken is looked up by CallbackRegistry after an event batch is
// drained; no Go function crosses the C boundary.
type Node struct {
	Kind          NodeKind
	Key           string
	Text          string
	Children      []Node
	Component     string
	CallbackToken uint64
	ForceCell     bool
	CellFallback  *Node
}

// View creates a view node with unkeyed children.
func View(children ...Node) Node { return Node{Kind: KindView, Children: children} }

// KeyedView creates a view node with a stable sibling key.
func KeyedView(key string, children ...Node) Node {
	return Node{Kind: KindView, Key: key, Children: children}
}

// Text creates a text node.
func Text(value string) Node { return Node{Kind: KindText, Text: value} }

// KeyedText creates a text node with a stable sibling key.
func KeyedText(key, value string) Node {
	return Node{Kind: KindText, Key: key, Text: value}
}

// Input creates a text-backed input node. Input editing and layout stay in
// the native runtime; this helper only gives the reconciler a stable host kind.
func Input(value string) Node { return Node{Kind: KindInput, Text: value} }

// KeyedInput creates a text-backed input node with a stable sibling key.
func KeyedInput(key, value string) Node {
	return Node{Kind: KindInput, Key: key, Text: value}
}

// ForcedCell retains a custom-paint host node and supplies its cell fallback.
// The Rust renderer owns the custom-paint semantics; Go only retains the
// fallback subtree in the same coarse mutation batch.
func ForcedCell(fallback Node) Node {
	return Node{Kind: KindCustomPaint, ForceCell: true, CellFallback: &fallback}
}

// State is the small component input used by the proof. Values are copied by
// NewState so component renders cannot mutate caller-owned state accidentally.
type State struct {
	Revision uint64
	Values   map[string]string
}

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

// Component renders one host-neutral tree from one state snapshot.
type Component struct {
	Name   string
	Render func(State) Node
}

// MutationKind identifies one coarse mutation operation in the native wire.
type MutationKind uint8

// Mutation is the subset of the native mutation contract needed by this proof.
// Properties, styles, and custom paint payloads deliberately remain outside
// Go's scope.
type Mutation struct {
	Kind        MutationKind
	Handle      Handle
	Parent      Handle
	Child       Handle
	Before      Handle
	Text        string
	Token       uint64
	Transaction uint64
}

// MutationBatch is a revisioned, atomic native mutation batch.
type MutationBatch struct {
	Revision   Version
	Operations []Mutation
}

// EncodeMutationBatch validates and encodes the bounded native mutation wire.
func EncodeMutationBatch(batch MutationBatch) ([]byte, error) {
	if batch.Revision.Major != ProtocolMajor || batch.Revision.Minor > ProtocolMinor {
		return nil, fmt.Errorf("%w: mutation protocol revision %d.%d", ErrInvalidNode, batch.Revision.Major, batch.Revision.Minor)
	}
	if len(batch.Operations) == 0 || len(batch.Operations) > MaxMutationRecords {
		return nil, fmt.Errorf("%w: mutation record count must be between 1 and %d", ErrInvalidNode, MaxMutationRecords)
	}
	commits := 0
	textBytes := 0
	for index, operation := range batch.Operations {
		if operation.Kind == MutationTagCommit {
			commits++
			if index != len(batch.Operations)-1 || operation.Transaction == 0 {
				return nil, fmt.Errorf("%w: commit must be the final operation with a non-zero transaction", ErrInvalidNode)
			}
			continue
		}
		if err := validateMutation(operation); err != nil {
			return nil, err
		}
		if operation.Text != "" {
			textBytes += len(operation.Text)
		}
		if textBytes > MaxMutationText {
			return nil, fmt.Errorf("%w: mutation text exceeds %d bytes", ErrInvalidNode, MaxMutationText)
		}
	}
	if commits != 1 {
		return nil, fmt.Errorf("%w: mutation batch must contain one final commit", ErrInvalidNode)
	}

	var encoded bytes.Buffer
	encoded.Grow(10 + len(batch.Operations)*25)
	encoded.WriteString(MutationMagic)
	putU16(&encoded, batch.Revision.Major)
	putU16(&encoded, batch.Revision.Minor)
	putU16(&encoded, uint16(len(batch.Operations)))
	for _, operation := range batch.Operations {
		encodeMutation(&encoded, operation)
	}
	if uint64(encoded.Len()) > MaxBatchBytes {
		return nil, invalidLimit(uint64(encoded.Len()), MaxBatchBytes)
	}
	return encoded.Bytes(), nil
}

// EncodeMutations is a convenience wrapper for the current protocol revision.
func EncodeMutations(operations []Mutation) ([]byte, error) {
	return EncodeMutationBatch(MutationBatch{Revision: NativeProtocolVersion, Operations: operations})
}

func validateMutation(operation Mutation) error {
	switch operation.Kind {
	case MutationTagCreateRoot, MutationTagDelete:
		return validateHandle(operation.Handle)
	case MutationTagCreateView:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		return validateHandle(operation.Parent)
	case MutationTagCreateText:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		if err := validateHandle(operation.Parent); err != nil {
			return err
		}
		return validateText(operation.Text)
	case MutationTagSetText:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		return validateText(operation.Text)
	case MutationTagAppend, MutationTagRemove:
		if err := validateHandle(operation.Parent); err != nil {
			return err
		}
		return validateHandle(operation.Child)
	case MutationTagCallback:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		if operation.Token == 0 {
			return fmt.Errorf("%w: callback token must be non-zero", ErrInvalidNode)
		}
		return nil
	case MutationTagInsertBefore:
		if err := validateHandle(operation.Parent); err != nil {
			return err
		}
		if err := validateHandle(operation.Child); err != nil {
			return err
		}
		return validateHandle(operation.Before)
	default:
		return fmt.Errorf("%w: unknown mutation tag %d", ErrInvalidNode, operation.Kind)
	}
}

func validateHandle(handle Handle) error {
	if handle.Session == 0 || handle.Node == 0 || handle.Generation == 0 {
		return fmt.Errorf("%w: handles must contain non-zero uint64 values", ErrInvalidNode)
	}
	return nil
}

func validateText(value string) error {
	if len(value) > MaxMutationText {
		return fmt.Errorf("%w: text exceeds %d bytes", ErrInvalidNode, MaxMutationText)
	}
	if !utf8.ValidString(value) {
		return fmt.Errorf("%w: text must be valid UTF-8", ErrInvalidNode)
	}
	return nil
}

func putU16(buffer *bytes.Buffer, value uint16) {
	var encoded [2]byte
	binary.LittleEndian.PutUint16(encoded[:], value)
	_, _ = buffer.Write(encoded[:])
}

func putU32(buffer *bytes.Buffer, value uint32) {
	var encoded [4]byte
	binary.LittleEndian.PutUint32(encoded[:], value)
	_, _ = buffer.Write(encoded[:])
}

func putU64(buffer *bytes.Buffer, value uint64) {
	var encoded [8]byte
	binary.LittleEndian.PutUint64(encoded[:], value)
	_, _ = buffer.Write(encoded[:])
}

func putHandle(buffer *bytes.Buffer, handle Handle) {
	putU64(buffer, handle.Session)
	putU64(buffer, handle.Node)
	putU64(buffer, handle.Generation)
}

func putText(buffer *bytes.Buffer, value string) {
	putU32(buffer, uint32(len(value)))
	_, _ = buffer.WriteString(value)
}

func encodeMutation(buffer *bytes.Buffer, operation Mutation) {
	buffer.WriteByte(byte(operation.Kind))
	switch operation.Kind {
	case MutationTagCreateRoot, MutationTagDelete:
		putHandle(buffer, operation.Handle)
	case MutationTagCreateView:
		putHandle(buffer, operation.Handle)
		putHandle(buffer, operation.Parent)
	case MutationTagCreateText:
		putHandle(buffer, operation.Handle)
		putHandle(buffer, operation.Parent)
		putText(buffer, operation.Text)
	case MutationTagSetText:
		putHandle(buffer, operation.Handle)
		putText(buffer, operation.Text)
	case MutationTagAppend, MutationTagRemove:
		putHandle(buffer, operation.Parent)
		putHandle(buffer, operation.Child)
	case MutationTagCallback:
		putHandle(buffer, operation.Handle)
		putU64(buffer, operation.Token)
	case MutationTagInsertBefore:
		putHandle(buffer, operation.Parent)
		putHandle(buffer, operation.Child)
		putHandle(buffer, operation.Before)
	case MutationTagCommit:
		putU64(buffer, operation.Transaction)
	}
}

// Handle identifies one retained host node in the native wire.
type Handle struct {
	Session    uint64
	Node       uint64
	Generation uint64
}

// HostHandle is the descriptive alias used by callers that prefer protocol
// terminology.
type HostHandle = Handle

// ReconcileStats reports one bounded tree walk and mutation emission.
type ReconcileStats struct {
	Visited         int
	Reused          int
	Created         int
	Updated         int
	Removed         int
	DraftLookups    int
	Reconciliations uint64
}

// ReconcileResult is one atomic mutation batch plus its current keyed handles.
type ReconcileResult struct {
	Batch       MutationBatch
	Encoded     []byte
	Bytes       []byte
	Handles     map[string]Handle
	Transaction uint64
	Stats       ReconcileStats
}

// ReconcilerOptions bounds the proof and optionally attaches a native session.
type ReconcilerOptions struct {
	Session   *Session
	SessionID uint64
	MaxNodes  int
	MaxDrafts int
	Callbacks *CallbackRegistry
}

type retainedNode struct {
	handle        Handle
	kind          NodeKind
	component     string
	text          string
	callbackToken uint64
	parent        string
	children      []string
}

// Reconciler keeps Go-side keyed identity and emits only coarse Rust-owned
// host mutations. It is deliberately not a second layout or style engine.
type Reconciler struct {
	session         *Session
	sessionID       uint64
	maxNodes        int
	maxDrafts       int
	callbacks       *CallbackRegistry
	records         map[string]retainedNode
	order           []string
	nextNode        uint64
	nextGeneration  uint64
	nextTransaction uint64
	disposed        bool
	disposal        *ReconcileResult
	lastStats       ReconcileStats
}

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
	if callbacks == nil {
		var err error
		callbacks, err = NewCallbackRegistry()
		if err != nil {
			return nil, err
		}
	}
	return &Reconciler{
		session:         session,
		sessionID:       sessionID,
		maxNodes:        maxNodes,
		maxDrafts:       maxDrafts,
		callbacks:       callbacks,
		records:         make(map[string]retainedNode),
		nextNode:        1,
		nextGeneration:  1,
		nextTransaction: 1,
	}, nil
}

// Callbacks returns the registry used for input event delivery.
func (r *Reconciler) Callbacks() *CallbackRegistry {
	if r == nil {
		return nil
	}
	return r.callbacks
}

// Reconcile evaluates one tree and returns an atomic batch. State is kept on
// the caller side; component rendering is provided by Render below.
func (r *Reconciler) Reconcile(root Node) (ReconcileResult, error) {
	if r == nil || r.disposed {
		return ReconcileResult{}, ErrReconcilerClosed
	}
	allocation := struct {
		node, generation, transaction uint64
	}{r.nextNode, r.nextGeneration, r.nextTransaction}
	stats := ReconcileStats{Reconciliations: r.lastStats.Reconciliations + 1}
	next := make(map[string]retainedNode)
	order := make([]string, 0)
	if err := r.visit(normalizeCellFallback(root), "root", "", true, next, &order, &allocation, &stats); err != nil {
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
		Batch:       batch,
		Encoded:     append([]byte(nil), encoded...),
		Bytes:       append([]byte(nil), encoded...),
		Handles:     handles,
		Transaction: allocation.transaction,
		Stats:       stats,
	}
	r.records = next
	r.order = order
	r.nextNode = allocation.node
	r.nextGeneration = allocation.generation
	r.nextTransaction = allocation.transaction + 1
	r.lastStats = stats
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
	previousRecords, previousOrder := r.records, r.order
	previousNode, previousGeneration := r.nextNode, r.nextGeneration
	previousTransaction, previousStats := r.nextTransaction, r.lastStats
	result, err := r.Reconcile(root)
	if err != nil {
		return CommitReceipt{}, ReconcileResult{}, err
	}
	receipt, err := r.session.Submit(result.Encoded)
	if err != nil {
		r.records, r.order = previousRecords, previousOrder
		r.nextNode, r.nextGeneration = previousNode, previousGeneration
		r.nextTransaction, r.lastStats = previousTransaction, previousStats
		return CommitReceipt{}, ReconcileResult{}, err
	}
	return receipt, result, nil
}

// EnqueueInput admits a semantic input event batch for registered callbacks.
func (r *Reconciler) EnqueueInput(encoded []byte) (DispatchReport, error) {
	if r == nil || r.disposed {
		return DispatchReport{}, ErrReconcilerClosed
	}
	return r.callbacks.EnqueueEvents(encoded)
}

// DispatchInput admits and synchronously dispatches a semantic input batch.
func (r *Reconciler) DispatchInput(ctx context.Context, encoded []byte, maximum ...int) (DispatchReport, error) {
	if r == nil || r.disposed {
		return DispatchReport{}, ErrReconcilerClosed
	}
	return r.callbacks.DispatchEvents(ctx, encoded, maximum...)
}

// Dispose emits one final deletion batch and rejects later reconciliation.
func (r *Reconciler) Dispose() (ReconcileResult, error) {
	if r == nil {
		return ReconcileResult{}, ErrReconcilerClosed
	}
	if r.disposal != nil {
		return *r.disposal, nil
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
	previous, hadPrevious := r.records[identity]
	survives := parentSurvives && hadPrevious && previous.kind == node.Kind && previous.component == node.Component
	if survives {
		stats.Reused++
	} else {
		stats.Visited++
	}
	record := retainedNode{
		kind:          node.Kind,
		component:     node.Component,
		text:          nodeText(node),
		callbackToken: node.CallbackToken,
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
	if node.ForceCell && node.CellFallback != nil && len(children) == 0 {
		children = []Node{*node.CellFallback}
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

func normalizeCellFallback(node Node) Node {
	if !node.ForceCell || node.CellFallback == nil || len(node.Children) != 0 {
		return node
	}
	node.Children = []Node{*node.CellFallback}
	return node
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
			if nextRecord.callbackToken != 0 {
				*operations = append(*operations, Mutation{Kind: MutationTagCallback, Handle: nextRecord.handle, Token: nextRecord.callbackToken})
			}
			continue
		}
		stats.Updated++
		if (nextRecord.kind == KindText || nextRecord.kind == KindInput) && previous.text != nextRecord.text {
			*operations = append(*operations, Mutation{Kind: MutationTagSetText, Handle: nextRecord.handle, Text: nextRecord.text})
		}
		if nextRecord.callbackToken != 0 && nextRecord.callbackToken != previous.callbackToken {
			*operations = append(*operations, Mutation{Kind: MutationTagCallback, Handle: nextRecord.handle, Token: nextRecord.callbackToken})
		}
	}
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
