//! Layout adapter that maps retained nodes to the solver and stores the resulting snapshot.

use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::BTreeSet;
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
    LayoutCondition, LayoutPlacement, LayoutRect, LayoutRequest, LayoutResult, LayoutScrollIntent,
    LayoutViewport, LayoutVisibleChildAnchor, MAX_LAYOUT_DEPTH, MAX_LAYOUT_DIMENSION,
    MAX_LAYOUT_NODES,
};
use super::overlay::presentation_result;
use super::paths::{build_node_paths, build_placement_ranges};
use super::solver::LayoutTree;
use super::types::{NodeBox, NodePlacement, SolveOutput, SolveWork};
use super::work::{LayoutCache, LayoutSnapshot};

/// The owned exact layout seam selected for the native engine.
#[derive(Clone, Debug)]
pub struct LayoutAdapter {
    limits: LayoutLimits,
    measurement_limits: IntrinsicMeasurementLimits,
    measurement_cache: RefCell<IntrinsicMeasurementCache>,
}

struct ValidatedDirtyIds {
    ids: BTreeSet<u64>,
    node_count: usize,
    stable_topology: bool,
    scroll_intents: BTreeSet<(u64, u64)>,
}

impl LayoutAdapter {
    /// Construct an adapter with the default protocol-aligned bounds.
    #[must_use]
    pub fn new() -> Self {
        Self {
            limits: LayoutLimits {
                max_nodes: MAX_LAYOUT_NODES,
                max_depth: MAX_LAYOUT_DEPTH,
                max_dimension: MAX_LAYOUT_DIMENSION,
            },
            measurement_limits: IntrinsicMeasurementLimits::default(),
            measurement_cache: RefCell::new(IntrinsicMeasurementCache::unvalidated(
                IntrinsicMeasurementLimits::default(),
            )),
        }
    }

    /// Construct an adapter with injected bounds.
    #[must_use]
    pub fn with_limits(limits: LayoutLimits) -> Self {
        Self {
            limits,
            measurement_limits: IntrinsicMeasurementLimits::default(),
            measurement_cache: RefCell::new(IntrinsicMeasurementCache::unvalidated(
                IntrinsicMeasurementLimits::default(),
            )),
        }
    }

    /// Construct an adapter with injected intrinsic measurement budgets.
    #[must_use]
    pub fn with_measurement_limits(measurement_limits: IntrinsicMeasurementLimits) -> Self {
        Self {
            limits: LayoutLimits::default(),
            measurement_limits,
            measurement_cache: RefCell::new(IntrinsicMeasurementCache::unvalidated(
                measurement_limits,
            )),
        }
    }

    /// Construct an adapter with injected layout and intrinsic budgets.
    #[must_use]
    pub fn with_limits_and_measurement_limits(
        limits: LayoutLimits,
        measurement_limits: IntrinsicMeasurementLimits,
    ) -> Self {
        Self {
            limits,
            measurement_limits,
            measurement_cache: RefCell::new(IntrinsicMeasurementCache::unvalidated(
                measurement_limits,
            )),
        }
    }

    /// Return the budgets used for the next solve.
    pub const fn limits(&self) -> LayoutLimits {
        self.limits
    }

    /// Return the intrinsic budgets used for the next solve.
    pub const fn measurement_limits(&self) -> IntrinsicMeasurementLimits {
        self.measurement_limits
    }

    /// Return intrinsic cache counters for this adapter.
    pub fn measurement_stats(&self) -> IntrinsicMeasurementStats {
        self.measurement_cache.borrow().stats()
    }

    /// Clear retained intrinsic results without changing configured budgets.
    pub fn clear_measurement_cache(&self) {
        self.measurement_cache.borrow_mut().clear();
    }

    /// Validate and solve one bounded request.
    ///
    /// # Errors
    ///
    /// Returns an error when the request violates layout limits or cannot be solved.
    pub fn solve(&self, request: &LayoutRequest) -> Result<LayoutResult, LayoutError> {
        let mut cache = self.measurement_cache.borrow_mut();
        self.solve_with_cache(request, &mut cache)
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
        let mut measurement_cache = self.measurement_cache.borrow_mut();
        self.solve_incremental_with_cache(request, layout_cache, dirty_ids, &mut measurement_cache)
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
        let mut measurement_cache = self.measurement_cache.borrow_mut();
        self.solve_incremental_with_cache_and_intents(
            Cow::Borrowed(request),
            layout_cache,
            dirty_ids,
            scroll_intents,
            &mut measurement_cache,
        )
    }

    /// Validate and solve one request using caller-owned retained cache state.
    pub(crate) fn solve_with_cache(
        &self,
        request: &LayoutRequest,
        cache: &mut IntrinsicMeasurementCache,
    ) -> Result<LayoutResult, LayoutError> {
        let mut tree = LayoutTree::new()?;
        self.solve_internal(
            request,
            cache,
            &mut tree,
            &mut SolveScratch::default(),
            ReuseInputs {
                previous: None,
                dirty_ids: &BTreeSet::new(),
                scroll_intents: &BTreeSet::new(),
                allow_reuse: false,
                skipping: false,
            },
        )
        .map(|output| presentation_result(output.result, &request.overlays))
    }

    pub(crate) fn solve_incremental_with_cache(
        &self,
        request: &LayoutRequest,
        layout_cache: &mut LayoutCache,
        dirty_ids: &[u64],
        measurement_cache: &mut IntrinsicMeasurementCache,
    ) -> Result<LayoutResult, LayoutError> {
        self.solve_incremental_with_cache_and_intents(
            Cow::Borrowed(request),
            layout_cache,
            dirty_ids,
            &[],
            measurement_cache,
        )
    }

    /// # Errors
    ///
    /// Returns [`LayoutError`] when the input or the current state is rejected.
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
        if scroll_intents.len() > self.limits.max_nodes {
            return Err(LayoutError::limit(
                "layout scroll intent count",
                scroll_intents.len(),
                self.limits.max_nodes,
            ));
        }
        if scroll_intents.is_empty()
            && !dirty_ids.is_empty()
            && let Some(result) = layout_cache.unchanged_result_for_dirty(&request, dirty_ids)
        {
            return Ok(result);
        }
        let requested_scroll_intents = requested_scroll_intent_set(scroll_intents)?;
        let ValidatedDirtyIds {
            ids: mut dirty_ids,
            node_count: validated_nodes,
            stable_topology,
            scroll_intents: active_scroll_intents,
        } = self.admit_request(
            &request,
            dirty_ids,
            &requested_scroll_intents,
            layout_cache.snapshot.as_ref(),
            &mut scratch.admitted,
        )?;
        dirty_ids.extend(active_scroll_intents.iter().map(|(id, _)| *id));
        if dirty_ids.is_empty()
            && let Some(result) = layout_cache.no_op_result_for_request(&request, validated_nodes)
        {
            return Ok(result);
        }

        let previous = layout_cache.snapshot.as_ref();
        let reusable_metadata = if stable_topology { previous } else { None };
        let allow_reuse =
            previous.is_some_and(|snapshot| snapshot.request.viewport == request.viewport);
        // The measurement cache is a bounded memo keyed by its full inputs, so entries a failed
        // solve leaves behind are still correct; it is updated in place instead of cloned per solve.
        if layout_cache.tree.is_none() {
            layout_cache.tree = Some(Rc::new(LayoutTree::new()?));
        }
        // The tree is shared with the engine this one was cloned from until a solve edits it.
        let Some(tree) = layout_cache.tree.as_mut().map(Rc::make_mut) else {
            return Err(LayoutError::invalid("layout runtime tree is missing"));
        };
        let mut output = self.solve_internal(
            &request,
            measurement_cache,
            tree,
            scratch,
            ReuseInputs {
                previous,
                dirty_ids: &dirty_ids,
                scroll_intents: &active_scroll_intents,
                allow_reuse,
                skipping: stable_topology && requested_scroll_intents.is_empty(),
            },
        )?;
        let node_paths = reusable_metadata.map_or_else(
            || build_node_paths(&request.root).map(Arc::new),
            |snapshot| Ok(Arc::clone(&snapshot.node_paths)),
        )?;
        let placement_ranges = reusable_metadata.map_or_else(
            || build_placement_ranges(&request.root, &output.result.placements).map(Arc::new),
            |snapshot| Ok(Arc::clone(&snapshot.placement_ranges)),
        )?;
        output.work.validated_nodes = output.work.validated_nodes.saturating_add(validated_nodes);
        output.work.snapshot_nodes = validated_nodes;
        output.work.result_copy_nodes = output.result.placements.len();
        let visible_scroll_anchors = committed_scroll_anchors(
            &request.root,
            &output.result.placements,
            &placement_ranges,
            &node_paths,
            &request.overlays,
        )?;
        let rebuilt_metadata = if stable_topology {
            None
        } else {
            Some(rebuilt_node_metadata(&mut output, previous)?)
        };
        let overlays = request.overlays.clone();
        let parts = SnapshotParts {
            stable_topology,
            node_paths,
            placement_ranges,
            visible_scroll_anchors,
            rebuilt_metadata,
        };
        let (result, work) = store_snapshot(layout_cache, scratch, request, output, parts)?;
        layout_cache.stats.record(work);
        Ok(presentation_result(result, &overlays))
    }

    /// Admit the request against the previous solve, walking unchanged subtrees only when the
    /// dirty ids can all be met there; otherwise admit the whole request.
    fn admit_request(
        &self,
        request: &LayoutRequest,
        dirty_ids: &[u64],
        requested_scroll_intents: &BTreeSet<(u64, u64)>,
        previous: Option<&LayoutSnapshot>,
        admitted_ids: &mut IdSet<u64>,
    ) -> Result<ValidatedDirtyIds, LayoutError> {
        // Subtrees the previous solve admitted unchanged are not walked again; a dirty id
        // that was not met in the walked part sends the request through a full admission.
        let skipping = previous
            .filter(|snapshot| snapshot.request.viewport == request.viewport)
            .filter(|_| requested_scroll_intents.is_empty());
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
                return Err(LayoutError::invalid_owned(format!(
                    "layout dirty ID {id} is not present in the request"
                )));
            }
            if !ids.insert(*id) {
                return Err(LayoutError::invalid_owned(format!(
                    "layout dirty ID {id} is duplicated"
                )));
            }
        }
        Ok(Some(ids))
    }

    fn validate_dirty_ids(
        &self,
        request: &LayoutRequest,
        dirty_ids: &[u64],
        requested_scroll_intents: &BTreeSet<(u64, u64)>,
        previous: Option<&LayoutSnapshot>,
        skipping: Option<&LayoutSnapshot>,
        admitted_ids: &mut IdSet<u64>,
    ) -> Result<Option<ValidatedDirtyIds>, LayoutError> {
        self.limits.validate()?;
        let previous_root = previous.map(|snapshot| &snapshot.request.root);

        admitted_ids.clear();
        let mut active_scroll_intents = BTreeSet::new();
        let mut stack = vec![(&request.root, previous_root, 0_usize)];
        let mut admitted_nodes = 0_usize;
        // Stable preorder identities keep the prior path and placement-range maps valid.
        let mut same_topology = previous_root.is_some();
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
            if previous_node.is_none_or(|previous_node| {
                previous_node.id != node.id
                    || previous_node.generation != node.generation
                    || previous_node.children.len() != node.children.len()
            }) {
                same_topology = false;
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
                return Err(LayoutError::invalid_owned(format!(
                    "layout node ID {} is duplicated",
                    node.id
                )));
            }
            let identity = (node.id, node.generation);
            if requested_scroll_intents.contains(&identity) {
                active_scroll_intents.insert(identity);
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
                let previous_child =
                    previous_node.and_then(|previous_node| previous_node.children.get(index));
                stack.push((&**child, previous_child.map(|previous| &**previous), child_depth));
            }
        }

        let Some(ids) = self.check_dirty_ids(dirty_ids, admitted_ids, skipping.is_some())? else {
            return Ok(None);
        };
        Ok(Some(ValidatedDirtyIds {
            ids,
            node_count: admitted_nodes,
            stable_topology: same_topology,
            scroll_intents: active_scroll_intents,
        }))
    }

    fn solve_internal(
        &self,
        request: &LayoutRequest,
        cache: &mut IntrinsicMeasurementCache,
        tree: &mut LayoutTree,
        scratch: &mut SolveScratch,
        reuse: ReuseInputs<'_>,
    ) -> Result<SolveOutput, LayoutError> {
        self.limits.validate()?;
        cache.limits().validate()?;
        let previous_root = reuse.previous.map(|snapshot| &snapshot.request.root);
        let mut context =
            SolveContext::new(self.limits, cache, tree, request.viewport, reuse, scratch)?;
        context.validate_node(&request.root, previous_root, 0)?;
        context.validate_conditions(&request.conditions)?;
        context.validate_overlays(&request.overlays)?;
        context.tree.sync(&request.root, request.viewport, context.skipping)?;
        let visits = context.tree.compute(request.viewport, context.measurement_cache)?;
        context.measurement_visits = context.measurement_visits.saturating_add(visits);
        let root = context.tree.solved(request.root.id)?;
        let mut viewport = request.viewport;
        if request.root.fit_height {
            // The frame is the content's height, or the reach of an open overlay, never more
            // than the rows offered.
            let used = root.height.max(context.tree.overlay_bottom());
            viewport.rows = u32::try_from(used).unwrap_or(0).clamp(1, viewport.rows.max(1));
        }
        let viewport_clip =
            Some(LayoutRect { x: 0, y: 0, width: viewport.columns, height: viewport.rows });
        context.place_or_reuse(
            &request.root,
            NodeBox { x: root.x, y: root.y, width: root.width, height: root.height },
            NodePlacement { owner_id: None, inherited_clip: viewport_clip, containing_block: None },
        )?;
        context.place_overlays(&request.overlays, viewport_clip, &request.root)?;
        let active_conditions = request
            .conditions
            .iter()
            .filter(|condition| condition.matches(request.viewport))
            .map(|condition| condition.name.clone())
            .collect();
        let result =
            LayoutResult { viewport, placements: context.placements.into(), active_conditions };
        scratch.dirty = context.subtree_dirty;
        scratch.seen = context.seen;
        Ok(SolveOutput {
            result,
            work: context.work,
            fingerprints: context.subtree_fingerprints,
            counts: context.subtree_counts,
            sticky: context.subtree_sticky,
            inherited_clips: context.inherited_clips,
            containing_blocks: context.containing_blocks,
        })
    }
}

fn requested_scroll_intent_set(
    scroll_intents: &[LayoutScrollIntent],
) -> Result<BTreeSet<(u64, u64)>, LayoutError> {
    let mut requested = BTreeSet::new();
    for intent in scroll_intents {
        if intent.node_id == 0 || intent.generation == 0 {
            return Err(LayoutError::invalid("layout scroll intent identities must be non-zero"));
        }
        requested.insert((intent.node_id, intent.generation));
    }
    Ok(requested)
}

/// Clip rectangles and boxes rebuilt for a changed topology.
type RebuiltMetadata = (IdMap<u64, Option<LayoutRect>>, IdMap<u64, Option<NodeBox>>);

/// Solve products that outlive one `solve_incremental_in` call.
struct SnapshotParts {
    stable_topology: bool,
    node_paths: Arc<IdMap<(u64, u64), Vec<usize>>>,
    placement_ranges: Arc<IdMap<u64, (usize, usize)>>,
    visible_scroll_anchors: Vec<LayoutVisibleChildAnchor>,
    rebuilt_metadata: Option<RebuiltMetadata>,
}

/// Publish the solved request into the cache, reusing buffers when the topology is stable.
fn store_snapshot(
    layout_cache: &mut LayoutCache,
    scratch: &mut SolveScratch,
    request: Cow<'_, LayoutRequest>,
    output: SolveOutput,
    parts: SnapshotParts,
) -> Result<(LayoutResult, SolveWork), LayoutError> {
    let SnapshotParts {
        stable_topology,
        node_paths,
        placement_ranges,
        visible_scroll_anchors,
        rebuilt_metadata,
    } = parts;
    let SolveOutput {
        result,
        work,
        fingerprints,
        counts,
        sticky,
        inherited_clips,
        containing_blocks,
    } = output;
    if stable_topology {
        let Some(snapshot) = layout_cache.snapshot.as_mut() else {
            return Err(LayoutError::invalid("layout snapshot disappeared during solve"));
        };
        snapshot.request = request.into_owned();
        // The placements are shared by reference count, not copied; the array this replaces
        // goes back to the scratch when no result holds it.
        let old = std::mem::replace(&mut snapshot.result, result.clone());
        if let Some(placements) = old.placements.into_unique() {
            scratch.placements = placements;
        }
        scratch.fingerprints = std::mem::replace(&mut snapshot.fingerprints, fingerprints);
        scratch.counts = std::mem::replace(&mut snapshot.counts, counts);
        scratch.sticky = std::mem::replace(&mut snapshot.sticky, sticky);
        snapshot.node_paths = node_paths;
        snapshot.placement_ranges = placement_ranges;
        snapshot.visible_scroll_anchors = visible_scroll_anchors;
        // Stable topology means reused nodes remain present in these maps.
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
            result: result.clone(),
            fingerprints,
            counts,
            sticky,
            node_paths,
            placement_ranges,
            visible_scroll_anchors,
            inherited_clips,
            containing_blocks,
        });
    }
    Ok((result, work))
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
