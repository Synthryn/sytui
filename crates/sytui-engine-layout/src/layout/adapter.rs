//! Layout adapter that maps retained nodes to the solver and stores the resulting snapshot.

use super::work::LayoutShift;
use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;
use std::sync::Arc;

use super::context::{ReuseInputs, SolveContext, SolveScratch};
use super::flow::committed_scroll_anchors;
use super::helpers::{IdMap, IdSet};
use super::limits::{
    IntrinsicMeasurementLimits, IntrinsicMeasurementStats, LayoutError, LayoutLimits,
};
use super::measurement::IntrinsicMeasurementCache;
use super::model::{
    LayoutCondition, LayoutNode, LayoutPlacement, LayoutRect, LayoutRequest, LayoutResult,
    LayoutScrollAxes, LayoutScrollIntent, LayoutViewport, LayoutVisibleChildAnchor,
};
use super::overlay::presentation_result;
use super::paths::{ChildPairs, NodePlaces};
use super::placements::LayoutPlacements;
use super::solver::LayoutTree;
use super::types::{ContainingBlock, NodeBox, NodePlacement, SolveOutput, SolveWork};
use super::units::LayoutUnits;
use super::work::{CellView, LayoutCache, LayoutSnapshot};
use crate::ScrollAxis;

/// Solves layout requests within fixed limits.
#[derive(Clone, Debug)]
pub struct LayoutAdapter {
    limits: LayoutLimits,
    measurement_cache: RefCell<IntrinsicMeasurementCache>,
}

/// How the nodes of a request differ from those of the previous one.
enum Topology {
    /// The same nodes at the same places.
    Same,
    /// Nodes came, and those named by id and generation went; none changed its parent or its
    /// place among the others that stay.
    Edited { departed: Vec<(u64, u64)> },
    /// Any other, or not known.
    Anew,
}

/// Whether this solve has more than one scroll.
pub(super) static TWO_SCROLLS: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

impl Topology {
    /// Whether what the previous solve keeps per node still holds for the nodes of both.
    const fn follows(&self) -> bool {
        !matches!(self, Self::Anew)
    }

    /// What the roots alone tell.
    fn of_roots(previous: Option<&LayoutNode>, root: &LayoutNode) -> Self {
        match previous {
            Some(held) if (held.id, held.generation) == (root.id, root.generation) => Self::Same,
            _ => Self::Anew,
        }
    }

    /// Takes in how the children of one more node pair; `told` when new nodes are told from moved
    /// ones.
    fn note(&mut self, pairs: &ChildPairs<'_>, told: bool) {
        if pairs.is_same() || matches!(self, Self::Anew) {
            return;
        }
        if !told {
            *self = Self::Anew;
            return;
        }
        let mut departed = self.departed().to_vec();
        identities(pairs.departed(), &mut departed);
        *self = Self::Edited { departed };
    }

    fn departed(&self) -> &[(u64, u64)] {
        match self {
            Self::Edited { departed } => departed,
            Self::Same | Self::Anew => &[],
        }
    }
}

struct ValidatedDirtyIds {
    ids: BTreeSet<u64>,
    node_count: usize,
    topology: Topology,
    /// No scrolled node sits in a subtree the previous solve placed unchanged.
    scrolled_in_walk: bool,
    scroll_intents: ScrollIntents,
}

impl LayoutAdapter {
    /// Construct an adapter with the default protocol-aligned bounds.
    #[must_use]
    pub fn new() -> Self {
        Self::with_limits(LayoutLimits::default())
    }

    /// Construct an adapter with injected bounds.
    #[must_use]
    pub fn with_limits(limits: LayoutLimits) -> Self {
        Self::with_limits_and_measurement_limits(limits, IntrinsicMeasurementLimits::default())
    }

    /// Construct an adapter with injected intrinsic measurement budgets.
    #[must_use]
    pub fn with_measurement_limits(measurement_limits: IntrinsicMeasurementLimits) -> Self {
        Self::with_limits_and_measurement_limits(LayoutLimits::default(), measurement_limits)
    }

    /// Construct an adapter with injected layout and intrinsic budgets.
    #[must_use]
    pub fn with_limits_and_measurement_limits(
        limits: LayoutLimits,
        measurement_limits: IntrinsicMeasurementLimits,
    ) -> Self {
        Self {
            limits,
            measurement_cache: RefCell::new(IntrinsicMeasurementCache::unvalidated(
                measurement_limits,
            )),
        }
    }

    /// Return the budgets used for the next solve.
    pub const fn limits(&self) -> LayoutLimits {
        self.limits
    }

    /// Return intrinsic cache counters for this adapter.
    pub fn measurement_stats(&self) -> IntrinsicMeasurementStats {
        self.measurement_cache.borrow().stats()
    }

    /// Validate and solve one bounded request.
    ///
    /// # Errors
    ///
    /// Returns an error when the request violates layout limits or cannot be solved.
    pub fn solve(&self, request: &LayoutRequest) -> Result<LayoutResult, LayoutError> {
        let mut cache = self.measurement_cache.borrow_mut();
        let mut tree = LayoutTree::new(request.units)?;
        self.solve_internal(
            request,
            &mut cache,
            &mut tree,
            &mut SolveScratch::default(),
            &IdMap::default(),
            ReuseInputs {
                previous: None,
                outdated: None,
                dirty_ids: &BTreeSet::new(),
                scroll_intents: &ScrollIntents::new(),
                allow_reuse: false,
                skipping: false,
                departed: &[],
            },
        )
        .map(|output| {
            let result = if request.units.is_cell() {
                output.result
            } else {
                request.units.cell_view(&output.result)
            };
            presentation_result(result, &request.overlays)
        })
    }

    /// Incrementally solve one request against a retained layout result.
    ///
    /// `dirty_ids` contains stable node identities whose geometry or intrinsic
    /// inputs changed. Ancestors may be included by the retained invalidation
    /// layer; the adapter still checks subtree fingerprints before reusing a
    /// placement, so an incomplete hint fails closed to fresh geometry rather
    /// than returning stale coordinates.
    ///
    /// # Errors
    ///
    /// Returns an error when the request or retained cache state cannot be solved.
    pub fn solve_incremental(
        &self,
        request: &LayoutRequest,
        layout_cache: &mut LayoutCache,
        dirty_ids: &[u64],
    ) -> Result<LayoutResult, LayoutError> {
        self.solve_incremental_with_cache_and_intents(
            Cow::Borrowed(request),
            layout_cache,
            dirty_ids,
            &[],
            &mut self.measurement_cache.borrow_mut(),
        )
    }

    /// Incrementally solve a request with one-shot explicit scroll intents.
    ///
    /// Matching node generations apply their authored scroll offset directly,
    /// bypassing the retained measured-scroll anchor for that owner. Stale
    /// generations are ignored.
    ///
    /// # Errors
    ///
    /// Returns an error when the request, cache, or intent identity is invalid.
    pub fn solve_incremental_with_scroll_intents(
        &self,
        request: &LayoutRequest,
        layout_cache: &mut LayoutCache,
        dirty_ids: &[u64],
        scroll_intents: &[LayoutScrollIntent],
    ) -> Result<LayoutResult, LayoutError> {
        self.solve_incremental_with_cache_and_intents(
            Cow::Borrowed(request),
            layout_cache,
            dirty_ids,
            scroll_intents,
            &mut self.measurement_cache.borrow_mut(),
        )
    }

    /// [`Self::solve_incremental_with_scroll_intents`] against a caller-owned measurement cache.
    ///
    /// # Errors
    ///
    /// Returns an error when the request, cache, or intent identity is invalid.
    pub fn solve_incremental_with_cache_and_intents(
        &self,
        request: Cow<'_, LayoutRequest>,
        layout_cache: &mut LayoutCache,
        dirty_ids: &[u64],
        scroll_intents: &[LayoutScrollIntent],
        measurement_cache: &mut IntrinsicMeasurementCache,
    ) -> Result<LayoutResult, LayoutError> {
        let mut scratch = layout_cache.scratch.take();
        let result = self.solve_incremental_in(
            request,
            layout_cache,
            dirty_ids,
            scroll_intents,
            measurement_cache,
            &mut scratch,
        );
        layout_cache.scratch.put(scratch);
        result
    }

    fn solve_incremental_in(
        &self,
        request: Cow<'_, LayoutRequest>,
        layout_cache: &mut LayoutCache,
        dirty_ids: &[u64],
        scroll_intents: &[LayoutScrollIntent],
        measurement_cache: &mut IntrinsicMeasurementCache,
        scratch: &mut SolveScratch,
    ) -> Result<LayoutResult, LayoutError> {
        layout_cache.enter_units(request.units);
        if scroll_intents.is_empty()
            && !dirty_ids.is_empty()
            && let Some(result) = layout_cache.unchanged_result_for_dirty(&request, dirty_ids)
        {
            return Ok(result);
        }
        let requested_scroll_intents = requested_scroll_axes(scroll_intents)?;
        TWO_SCROLLS.store(
            requested_scroll_intents.len() > 1,
            std::sync::atomic::Ordering::Relaxed,
        );
        if requested_scroll_intents.len() > self.limits.max_nodes {
            return Err(LayoutError::limit(
                "layout scroll intent count",
                requested_scroll_intents.len(),
                self.limits.max_nodes,
            ));
        }
        let ValidatedDirtyIds {
            ids: mut dirty_ids,
            node_count: validated_nodes,
            topology,
            scrolled_in_walk,
            scroll_intents: active_scroll_intents,
        } = self.admit_request(
            &request,
            dirty_ids,
            &requested_scroll_intents,
            layout_cache.snapshot.as_ref(),
            &mut scratch.admitted,
        )?;
        dirty_ids.extend(active_scroll_intents.keys().map(|(id, _)| *id));
        if dirty_ids.is_empty()
            && let Some(result) = layout_cache.no_op_result_for_request(&request, validated_nodes)
        {
            return Ok(result);
        }

        let previous = layout_cache.snapshot.as_ref();
        let allow_reuse =
            previous.is_some_and(|snapshot| snapshot.request.viewport == request.viewport);
        // The measurement cache is a bounded memo keyed by its full inputs, so entries a failed
        // solve leaves behind are still correct; it is updated in place instead of cloned per solve.
        let tree = match &mut layout_cache.tree {
            Some(tree) => tree,
            None => layout_cache.tree.insert(Rc::new(LayoutTree::new(request.units)?)),
        };
        // The tree is shared with the engine this one was cloned from until a solve edits it.
        let tree = Rc::make_mut(tree);
        let mut output = self.solve_internal(
            &request,
            measurement_cache,
            tree,
            scratch,
            &layout_cache.shifts,
            ReuseInputs {
                previous,
                outdated: layout_cache.outdated.as_ref(),
                dirty_ids: &dirty_ids,
                scroll_intents: &active_scroll_intents,
                allow_reuse,
                skipping: topology.follows() && scrolled_in_walk,
                departed: topology.departed(),
            },
        )?;
        let places = match (&topology, previous) {
            (Topology::Same, Some(previous)) => Arc::clone(&previous.places),
            (Topology::Edited { departed }, Some(previous)) => {
                let mut places = NodePlaces::clone(&previous.places);
                let before = &previous.request.root;
                places.follow(before, &request.root, departed, &output.result.placements)?;
                Arc::new(places)
            }
            _ => Arc::new(NodePlaces::of(&request.root, &output.result.placements)?),
        };
        output.work.validated_nodes = output.work.validated_nodes.saturating_add(validated_nodes);
        output.work.snapshot_nodes = validated_nodes;
        output.work.result_copy_nodes = output.result.placements.len();
        let anchors_of = |placements: &[LayoutPlacement]| {
            committed_scroll_anchors(&request.root, placements, &places, &request.overlays)
        };
        let visible_scroll_anchors = anchors_of(&output.result.placements)?;
        let cells = cell_view(request.units, &output.result, anchors_of)?;
        let rebuilt_metadata = if topology.follows() {
            None
        } else {
            Some(rebuilt_node_metadata(&mut output, previous)?)
        };
        let overlays = request.overlays.clone();
        let parts =
            SnapshotParts { topology, places, visible_scroll_anchors, cells, rebuilt_metadata };
        let (result, work) = store_snapshot(layout_cache, scratch, request, output, parts)?;
        layout_cache.outdated = None;
        layout_cache.stats.record(work);
        layout_cache.shifts_changed = false;
        Ok(presentation_result(result, &overlays))
    }

    /// Admit the request against the previous solve, walking unchanged subtrees only when the
    /// dirty ids can all be met there; otherwise admit the whole request.
    fn admit_request(
        &self,
        request: &LayoutRequest,
        dirty_ids: &[u64],
        requested_scroll_intents: &ScrollIntents,
        previous: Option<&LayoutSnapshot>,
        admitted_ids: &mut IdSet<u64>,
    ) -> Result<ValidatedDirtyIds, LayoutError> {
        // Subtrees the previous solve admitted unchanged are not walked again; a dirty id or a
        // scrolled node not met in the walked part sends the request through a full admission.
        let skipping = previous.filter(|snapshot| snapshot.request.viewport == request.viewport);
        let mut admitted = self.validate_dirty_ids(
            request,
            dirty_ids,
            requested_scroll_intents,
            previous,
            skipping,
            admitted_ids,
        )?;
        if admitted.is_none() {
            admitted = self.validate_dirty_ids(
                request,
                dirty_ids,
                requested_scroll_intents,
                previous,
                None,
                admitted_ids,
            )?;
        }
        admitted.ok_or_else(|| LayoutError::invalid("layout admission was incomplete"))
    }

    /// `Ok(None)` means a dirty id was not met while skipping unchanged subtrees.
    fn check_dirty_ids(
        &self,
        dirty_ids: &[u64],
        admitted_ids: &IdSet<u64>,
        skipping: bool,
    ) -> Result<Option<BTreeSet<u64>>, LayoutError> {
        if dirty_ids.len() > self.limits.max_nodes {
            return Err(LayoutError::limit(
                "layout dirty ID count",
                dirty_ids.len(),
                self.limits.max_nodes,
            ));
        }
        let mut ids = BTreeSet::new();
        for id in dirty_ids {
            if *id == 0 {
                return Err(LayoutError::invalid("layout dirty IDs must be non-zero"));
            }
            if !admitted_ids.contains(id) {
                if skipping {
                    return Ok(None);
                }
                return Err(LayoutError::invalid(format!(
                    "layout dirty ID {id} is not present in the request"
                )));
            }
            if !ids.insert(*id) {
                return Err(LayoutError::invalid(format!("layout dirty ID {id} is duplicated")));
            }
        }
        Ok(Some(ids))
    }

    fn validate_dirty_ids(
        &self,
        request: &LayoutRequest,
        dirty_ids: &[u64],
        requested_scroll_intents: &ScrollIntents,
        previous: Option<&LayoutSnapshot>,
        skipping: Option<&LayoutSnapshot>,
        admitted_ids: &mut IdSet<u64>,
    ) -> Result<Option<ValidatedDirtyIds>, LayoutError> {
        self.limits.validate()?;
        let previous_root = previous.map(|snapshot| &snapshot.request.root);

        admitted_ids.clear();
        let mut active_scroll_intents = ScrollIntents::new();
        let mut stack = vec![(&request.root, previous_root, 0_usize)];
        let mut admitted_nodes = 0_usize;
        let mut topology = Topology::of_roots(previous_root, &request.root);
        while let Some((node, previous_node, depth)) = stack.pop() {
            // The very allocation the previous solve admitted: counted, not walked.
            if let (Some(snapshot), Some(previous_node)) = (skipping, previous_node)
                && std::ptr::eq(previous_node, node)
                && let Some(count) = snapshot.counts.get(&(node.id, node.generation))
            {
                admitted_nodes = admitted_nodes.saturating_add(*count);
                if admitted_nodes > self.limits.max_nodes {
                    return Err(LayoutError::limit(
                        "layout node count",
                        admitted_nodes,
                        self.limits.max_nodes,
                    ));
                }
                continue;
            }
            // Only a walk that knows what it skips tells a node that came from one that moved.
            if let Some(snapshot) = skipping
                && previous_node.is_none()
                && snapshot.places.contains(node.id)
            {
                return Ok(None);
            }
            let pairs = previous_node.map(|previous_node| ChildPairs::of(previous_node, node));
            if let Some(pairs) = &pairs {
                topology.note(pairs, skipping.is_some());
            }
            if depth >= self.limits.max_depth {
                return Err(LayoutError::limit(
                    "layout depth",
                    depth.saturating_add(1),
                    self.limits.max_depth,
                ));
            }
            admitted_nodes = admitted_nodes.checked_add(1).ok_or_else(LayoutError::overflow)?;
            if admitted_nodes > self.limits.max_nodes {
                return Err(LayoutError::limit(
                    "layout node count",
                    admitted_nodes,
                    self.limits.max_nodes,
                ));
            }
            if node.id == 0 {
                return Err(LayoutError::invalid("layout node IDs must be non-zero"));
            }
            if node.generation == 0 {
                return Err(LayoutError::invalid("layout node generations must be non-zero"));
            }
            if !admitted_ids.insert(node.id) {
                return Err(LayoutError::invalid(format!(
                    "layout node ID {} is duplicated",
                    node.id
                )));
            }
            let identity = (node.id, node.generation);
            if let Some(axes) = requested_scroll_intents.get(&identity) {
                active_scroll_intents.insert(identity, *axes);
            }

            let child_depth = depth.saturating_add(1);
            if !node.children.is_empty() && child_depth >= self.limits.max_depth {
                return Err(LayoutError::limit(
                    "layout depth",
                    child_depth.saturating_add(1),
                    self.limits.max_depth,
                ));
            }
            let remaining_nodes = self.limits.max_nodes.saturating_sub(admitted_nodes);
            if node.children.len() > remaining_nodes {
                return Err(LayoutError::limit(
                    "layout node count",
                    admitted_nodes.saturating_add(node.children.len()),
                    self.limits.max_nodes,
                ));
            }
            for (index, child) in node.children.iter().enumerate().rev() {
                let previous_child = pairs.as_ref().and_then(|pairs| pairs.previous(index));
                stack.push((&**child, previous_child, child_depth));
            }
        }

        let Some(ids) = self.check_dirty_ids(dirty_ids, admitted_ids, skipping.is_some())? else {
            return Ok(None);
        };
        if skipping.is_some() && active_scroll_intents.len() != requested_scroll_intents.len() {
            return Ok(None);
        }
        Ok(Some(ValidatedDirtyIds {
            ids,
            node_count: admitted_nodes,
            topology,
            scrolled_in_walk: skipping.is_some() || active_scroll_intents.is_empty(),
            scroll_intents: active_scroll_intents,
        }))
    }

    fn solve_internal(
        &self,
        request: &LayoutRequest,
        cache: &mut IntrinsicMeasurementCache,
        tree: &mut LayoutTree,
        scratch: &mut SolveScratch,
        shifts: &IdMap<u64, LayoutShift>,
        reuse: ReuseInputs<'_>,
    ) -> Result<SolveOutput, LayoutError> {
        self.limits.validate()?;
        cache.limits().validate()?;
        let previous_root = reuse.previous.map(|snapshot| &snapshot.request.root);
        let units = request.units;
        let mut context =
            SolveContext::new((self.limits, units), cache, tree, request.viewport, reuse, scratch)?;
        context.validate_node(&request.root, previous_root, 0)?;
        context.validate_conditions(&request.conditions)?;
        context.validate_overlays(&request.overlays)?;
        let mut viewport = context.viewport;
        context.tree.sync(&request.root, viewport, context.skipping, context.departed)?;
        let visits = context.tree.compute(viewport, context.measurement_cache)?;
        context.measurement_visits = context.measurement_visits.saturating_add(visits);
        let root = context.tree.solved(request.root.id)?;
        if request.root.fit_height {
            // The frame is the content's height, or the reach of an open overlay, never more
            // than the rows offered.
            let used = root.height.max(context.tree.overlay_bottom());
            let rows = u32::try_from(used).unwrap_or(0).div_ceil(units.rows);
            viewport.rows = rows.clamp(1, request.viewport.rows.max(1)) * units.rows;
        }
        let viewport_clip =
            Some(LayoutRect { x: 0, y: 0, width: viewport.columns, height: viewport.rows });
        context.place_or_reuse(
            &request.root,
            NodeBox { x: root.x, y: root.y, width: root.width, height: root.height },
            NodePlacement { owner_id: None, inherited_clip: viewport_clip, containing_block: None },
        )?;
        context.place_overlays(&request.overlays, viewport_clip, &request.root, shifts)?;
        let active_conditions = request
            .conditions
            .iter()
            .filter(|condition| condition.matches(request.viewport))
            .map(|condition| condition.name.clone())
            .collect();
        let placements =
            LayoutPlacements::from(context.placements).with_fragments(context.fragments);
        let result = LayoutResult { viewport, placements, active_conditions };
        scratch.dirty = context.subtree_dirty;
        scratch.seen = context.seen;
        Ok(SolveOutput {
            result,
            work: context.work,
            fingerprints: context.subtree_fingerprints,
            counts: context.subtree_counts,
            sticky: context.subtree_sticky,
            unscrolled: context.unscrolled,
            fractions: context.fractions,
            inherited_clips: context.inherited_clips,
            containing_blocks: context.containing_blocks,
        })
    }
}

/// Adds the ids and generations of `nodes` and everything in them.
fn identities(nodes: &[Rc<LayoutNode>], found: &mut Vec<(u64, u64)>) {
    for node in nodes {
        found.push((node.id, node.generation));
        identities(&node.children, found);
    }
}

/// The axes the host scrolled, by node and generation.
type ScrollIntents = BTreeMap<(u64, u64), LayoutScrollAxes>;

fn requested_scroll_axes(
    scroll_intents: &[LayoutScrollIntent],
) -> Result<ScrollIntents, LayoutError> {
    let mut requested = ScrollIntents::new();
    for intent in scroll_intents {
        if intent.node_id == 0 || intent.generation == 0 {
            return Err(LayoutError::invalid("layout scroll intent identities must be non-zero"));
        }
        let axes = requested.entry((intent.node_id, intent.generation)).or_default();
        match intent.axis {
            ScrollAxis::Rows => axes.rows = true,
            ScrollAxis::Columns => axes.columns = true,
        }
    }
    Ok(requested)
}

/// Clip rectangles and boxes rebuilt for a changed topology.
type RebuiltMetadata = (IdMap<u64, Option<LayoutRect>>, IdMap<u64, Option<ContainingBlock>>);

/// `solved` as cells, with its scroll anchors in cells; `None` where its units are cells.
fn cell_view(
    units: LayoutUnits,
    solved: &LayoutResult,
    anchors_of: impl Fn(&[LayoutPlacement]) -> Result<Vec<LayoutVisibleChildAnchor>, LayoutError>,
) -> Result<Option<CellView>, LayoutError> {
    if units.is_cell() {
        return Ok(None);
    }
    let result = units.cell_view(solved);
    let anchors = anchors_of(&result.placements)?;
    Ok(Some(CellView { result, anchors }))
}

/// Solve products that outlive one `solve_incremental_in` call.
struct SnapshotParts {
    topology: Topology,
    places: Arc<NodePlaces>,
    visible_scroll_anchors: Vec<LayoutVisibleChildAnchor>,
    cells: Option<CellView>,
    rebuilt_metadata: Option<RebuiltMetadata>,
}

/// Publish the solved request into the cache, reusing buffers when it follows the previous one.
fn store_snapshot(
    layout_cache: &mut LayoutCache,
    scratch: &mut SolveScratch,
    request: Cow<'_, LayoutRequest>,
    output: SolveOutput,
    parts: SnapshotParts,
) -> Result<(LayoutResult, SolveWork), LayoutError> {
    let SnapshotParts { topology, places, visible_scroll_anchors, cells, rebuilt_metadata } = parts;
    let SolveOutput {
        result,
        work,
        fingerprints,
        counts,
        sticky,
        unscrolled,
        fractions,
        inherited_clips,
        containing_blocks,
    } = output;
    let shown = cells.as_ref().map_or(&result, |cells| &cells.result).clone();
    if topology.follows() {
        let Some(snapshot) = layout_cache.snapshot.as_mut() else {
            return Err(LayoutError::invalid("layout snapshot disappeared during solve"));
        };
        snapshot.request = request.into_owned();
        // The placements are shared by reference count, not copied; the array this replaces
        // goes back to the scratch when no result holds it.
        let old = std::mem::replace(&mut snapshot.result, result);
        snapshot.cells = cells;
        if let Some(placements) = old.placements.into_unique() {
            scratch.placements = placements;
        }
        scratch.fingerprints = std::mem::replace(&mut snapshot.fingerprints, fingerprints);
        scratch.counts = std::mem::replace(&mut snapshot.counts, counts);
        scratch.sticky = std::mem::replace(&mut snapshot.sticky, sticky);
        snapshot.unscrolled = unscrolled;
        snapshot.fractions = fractions;
        snapshot.places = places;
        snapshot.visible_scroll_anchors = visible_scroll_anchors;
        // Reused nodes remain present in these maps.
        for (id, _) in topology.departed() {
            snapshot.inherited_clips.remove(id);
            snapshot.containing_blocks.remove(id);
        }
        snapshot.inherited_clips.extend(inherited_clips);
        snapshot.containing_blocks.extend(containing_blocks);
    } else {
        let Some((inherited_clips, containing_blocks)) = rebuilt_metadata else {
            return Err(LayoutError::invalid("layout metadata was not rebuilt"));
        };
        if let Some(old) = layout_cache.snapshot.take() {
            scratch.fingerprints = old.fingerprints;
            scratch.counts = old.counts;
            scratch.sticky = old.sticky;
            if let Some(placements) = old.result.placements.into_unique() {
                scratch.placements = placements;
            }
        }
        layout_cache.snapshot = Some(LayoutSnapshot {
            request: request.into_owned(),
            result,
            cells,
            fingerprints,
            counts,
            sticky,
            unscrolled,
            fractions,
            places,
            visible_scroll_anchors,
            inherited_clips,
            containing_blocks,
        });
    }
    Ok((shown, work))
}

fn rebuilt_node_metadata(
    output: &mut SolveOutput,
    previous: Option<&LayoutSnapshot>,
) -> Result<RebuiltMetadata, LayoutError> {
    Ok((
        complete_node_metadata(
            &output.result.placements,
            std::mem::take(&mut output.inherited_clips),
            previous.map(|snapshot| &snapshot.inherited_clips),
            "layout inherited clip is missing",
        )?,
        complete_node_metadata(
            &output.result.placements,
            std::mem::take(&mut output.containing_blocks),
            previous.map(|snapshot| &snapshot.containing_blocks),
            "layout containing block is missing",
        )?,
    ))
}

fn complete_node_metadata<T: Copy>(
    placements: &[LayoutPlacement],
    computed: IdMap<u64, T>,
    previous: Option<&IdMap<u64, T>>,
    missing_message: &'static str,
) -> Result<IdMap<u64, T>, LayoutError> {
    let Some(previous) = previous else {
        return Ok(computed);
    };

    let mut complete = IdMap::default();
    for placement in placements.iter().filter(|placement| !placement.is_overlay) {
        let value = computed
            .get(&placement.id)
            .or_else(|| previous.get(&placement.id))
            .copied()
            .ok_or_else(|| LayoutError::invalid(missing_message))?;
        complete.insert(placement.id, value);
    }
    Ok(complete)
}

impl Default for LayoutAdapter {
    fn default() -> Self {
        Self::new()
    }
}

impl LayoutCondition {
    fn matches(&self, viewport: LayoutViewport) -> bool {
        self.min_columns.is_none_or(|minimum| viewport.columns >= minimum)
            && self.max_columns.is_none_or(|maximum| viewport.columns <= maximum)
            && self.min_rows.is_none_or(|minimum| viewport.rows >= minimum)
            && self.max_rows.is_none_or(|maximum| viewport.rows <= maximum)
    }
}
