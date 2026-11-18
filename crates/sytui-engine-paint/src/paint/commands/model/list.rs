use std::{collections::BTreeMap, fmt, num::NonZeroU64};

use crate::custom_paint::{
    CustomPaintAuthority, CustomPaintId, CustomPaintRegistration, CustomPaintUsage,
};

use super::super::super::{
    geometry::PaintRect,
    types::{MAX_PAINT_DEBUG_BYTES, PaintError, PaintLimits, PaintResourceTable, ResourceIdentity},
    validation::{CappedDebugWriter, PaintTextBudget},
};
use super::{PaintNode, PaintNodeIter};

/// Canonical ordered sequence of paint nodes.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintList {
    pub(in crate::paint::commands) nodes: Vec<PaintNode>,
    pub(in crate::paint::commands) limits: PaintLimits,
    pub(in crate::paint::commands) node_count: usize,
    pub(in crate::paint::commands) clip_count: usize,
    pub(in crate::paint::commands) resources: BTreeMap<ResourceIdentity, NonZeroU64>,
    pub(in crate::paint::commands) text_budget: PaintTextBudget,
    pub(in crate::paint::commands) custom_usage: CustomPaintUsage,
    pub(in crate::paint::commands) custom_registrations:
        BTreeMap<CustomPaintId, CustomPaintRegistration>,
    pub(in crate::paint::commands) custom_authorities:
        BTreeMap<CustomPaintId, CustomPaintAuthority>,
    pub(in crate::paint::commands) effective_bounds: Option<PaintRect>,
}

/// Alias spelling for the paint intermediate representation.
pub type PaintIr = PaintList;
/// Contract spelling for the paint intermediate representation.
pub type PaintIR = PaintList;

impl PaintList {
    #[must_use]
    pub fn rich_style_bytes(&self, measure: crate::RichStyleMeasure) -> Option<usize> {
        rich_node_storage(&self.nodes, measure)
    }

    /// Construct an empty list with default bounds.
    #[must_use]
    pub fn new() -> Self {
        Self {
            nodes: Vec::new(),
            limits: PaintLimits::default(),
            node_count: 0,
            clip_count: 0,
            resources: BTreeMap::new(),
            text_budget: PaintTextBudget::default(),
            custom_usage: CustomPaintUsage::default(),
            custom_registrations: BTreeMap::new(),
            custom_authorities: BTreeMap::new(),
            effective_bounds: None,
        }
    }

    /// Construct an empty list with explicit bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the limits are invalid.
    pub fn with_limits(limits: PaintLimits) -> Result<Self, PaintError> {
        limits.validate()?;
        Ok(Self {
            nodes: Vec::new(),
            limits,
            node_count: 0,
            clip_count: 0,
            resources: BTreeMap::new(),
            text_budget: PaintTextBudget::default(),
            custom_usage: CustomPaintUsage::default(),
            custom_registrations: BTreeMap::new(),
            custom_authorities: BTreeMap::new(),
            effective_bounds: None,
        })
    }

    /// Construct by admitting nodes in source order.
    ///
    /// # Errors
    ///
    /// Returns an error when a node or list budget is invalid.
    pub fn from_nodes(nodes: Vec<PaintNode>) -> Result<Self, PaintError> {
        let mut list = Self::new();
        for node in &nodes {
            list.admit_metadata_in_place(node)?;
        }
        list.nodes = nodes;
        Ok(list)
    }

    /// Return the limits enforced by this list.
    #[must_use]
    pub const fn limits(&self) -> PaintLimits {
        self.limits
    }

    /// Return top-level nodes in source order.
    #[must_use]
    pub fn nodes(&self) -> &[PaintNode] {
        &self.nodes
    }

    /// Plan the smallest renderer-neutral raster promotions for this list.
    ///
    /// The planner keeps ordinary panels and native text on the cell path and
    /// returns only contexts whose exact order or effect semantics need a
    /// graphics-capable lowerer.
    ///
    /// # Errors
    ///
    /// Returns a bounded planning error when paint admission, stacking, or
    /// promotion work cannot be represented.
    pub fn plan_raster_promotions(
        &self,
    ) -> Result<crate::RasterPromotionPlan, crate::RasterPromotionError> {
        crate::raster_promotion::plan_raster_promotions(self)
    }

    /// Plan raster promotions using an explicit renderer-neutral profile.
    ///
    /// # Errors
    ///
    /// Returns a bounded planning error when paint admission, stacking, or
    /// promotion work cannot be represented.
    pub fn plan_raster_promotions_with_profile(
        &self,
        profile: crate::RasterPromotionProfile,
    ) -> Result<crate::RasterPromotionPlan, crate::RasterPromotionError> {
        crate::raster_promotion::plan_raster_promotions_with_profile(self, profile)
    }

    /// Plan raster promotions with an explicit modal-context marker.
    ///
    /// # Errors
    ///
    /// Returns a bounded planning error when paint admission, stacking, the
    /// marker, or promotion work cannot be represented.
    pub fn plan_raster_promotions_with_modal_marker(
        &self,
        profile: crate::RasterPromotionProfile,
        modal: &crate::RasterPromotionModalMarker,
    ) -> Result<crate::RasterPromotionPlan, crate::RasterPromotionError> {
        crate::raster_promotion::plan_raster_promotions_with_modal_marker(self, profile, modal)
    }

    /// Return the number of top-level nodes.
    #[must_use]
    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    /// Return whether the list has no top-level nodes.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    /// Return the number of nodes in canonical preorder, including children.
    #[must_use]
    pub fn node_count(&self) -> usize {
        self.node_count
    }

    /// Return the number of immutable clip entries in canonical list order.
    #[must_use]
    pub fn clip_count(&self) -> usize {
        self.clip_count
    }

    /// Return the number of immutable clip entries in canonical list order.
    #[must_use]
    pub fn clip_entry_count(&self) -> usize {
        self.clip_count()
    }

    /// Return the number of distinct resource references.
    #[must_use]
    pub fn resource_count(&self) -> usize {
        self.resources.len()
    }

    /// Return UTF-8 metadata bytes, counted once per native-text resource.
    #[must_use]
    pub const fn text_bytes(&self) -> usize {
        self.text_budget.bytes
    }

    /// Return source ranges, counted once per native-text resource.
    #[must_use]
    pub const fn text_range_count(&self) -> usize {
        self.text_budget.ranges
    }

    /// Return aggregate custom payload/path/text/semantic usage.
    #[must_use]
    pub const fn custom_usage(&self) -> CustomPaintUsage {
        self.custom_usage
    }

    /// Return aggregate custom payload bytes.
    #[must_use]
    pub const fn custom_payload_bytes(&self) -> usize {
        self.custom_usage.payload_bytes()
    }

    /// Return aggregate custom path command count.
    #[must_use]
    pub const fn custom_path_commands(&self) -> usize {
        self.custom_usage.path_commands()
    }

    /// Return aggregate custom text bytes.
    #[must_use]
    pub const fn custom_text_bytes(&self) -> usize {
        self.custom_usage.text_bytes()
    }

    /// Return aggregate custom semantic metadata bytes.
    #[must_use]
    pub const fn custom_semantic_bytes(&self) -> usize {
        self.custom_usage.semantic_bytes()
    }

    /// Return checked effective output bounds for the complete list.
    #[must_use]
    pub const fn effective_bounds(&self) -> Option<PaintRect> {
        self.effective_bounds
    }

    /// Return deterministic diagnostic serialization.
    ///
    /// This is a Rust debug representation, not a wire format. Renderers
    /// consume iter instead.
    #[must_use]
    pub fn serialize_debug(&self) -> String {
        let mut writer = CappedDebugWriter::new(MAX_PAINT_DEBUG_BYTES);
        #[expect(
            clippy::let_underscore_must_use,
            reason = "formatting into an in-memory buffer cannot fail"
        )]
        let _ = fmt::write(&mut writer, format_args!("{self:?}"));
        writer.finish()
    }

    /// Alias for `serialize_debug`.
    #[must_use]
    pub fn debug_string(&self) -> String {
        self.serialize_debug()
    }

    /// Return a snapshot of the list's currently referenced resources.
    #[must_use]
    pub fn resource_table(&self) -> PaintResourceTable {
        PaintResourceTable { generations: self.resources.clone() }
    }
}

impl Default for PaintList {
    fn default() -> Self {
        Self::new()
    }
}

impl<'a> IntoIterator for &'a PaintList {
    type Item = &'a PaintNode;
    type IntoIter = PaintNodeIter<'a>;

    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}

fn rich_node_storage(nodes: &Vec<PaintNode>, measure: crate::RichStyleMeasure) -> Option<usize> {
    use crate::vector_bytes;
    let mut rich = false;
    let mut total = 0_usize;
    for node in nodes {
        let bytes = match node {
            PaintNode::Path(value) => {
                rich = true;
                vector_bytes(&value.commands, measure)?
                    .checked_add(value.alt.as_ref().map_or(0, String::len))?
            }
            PaintNode::Gradient(value) => {
                rich = true;
                vector_bytes(&value.stops, measure)?
            }
            PaintNode::Shadow(_) => {
                rich = true;
                0
            }
            PaintNode::Clip(value) => rich_node_storage(&value.children, measure)?,
            PaintNode::ClipChain(value) => {
                let children = rich_node_storage(&value.children, measure)?;
                if children == 0 {
                    0
                } else {
                    children.checked_add(value.chain.owned_storage_bytes()?)?
                }
            }
            PaintNode::Transform(value) => rich_node_storage(&value.children, measure)?,
            PaintNode::OpacityGroup(value) => rich_node_storage(&value.children, measure)?,
            PaintNode::Custom(_)
            | PaintNode::NativeTextAnchor(_)
            | PaintNode::CellSurface(_)
            | PaintNode::Rect(_)
            | PaintNode::RoundedRect(_)
            | PaintNode::Image(_) => 0,
        };
        rich |= bytes != 0;
        total = total.checked_add(bytes)?;
    }
    if rich { total.checked_add(vector_bytes(nodes, measure)?) } else { Some(0) }
}
