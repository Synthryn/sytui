use std::{collections::BTreeMap, fmt, num::NonZeroU64};

/// Maximum number of resources admitted by one composition model.
pub const MAX_COMPOSITION_RESOURCES: usize = 65_536;
/// Maximum number of placements admitted by one composition model.
pub const MAX_COMPOSITION_PLACEMENTS: usize = 65_536;
/// Maximum placeholder label length in bytes.
pub const MAX_COMPOSITION_PLACEHOLDER_BYTES: usize = 16_384;
/// Maximum animation frames represented by one placement.
pub const MAX_COMPOSITION_ANIMATION_FRAMES: u32 = 65_536;

macro_rules! composition_id {
    ($name:ident, $docs:literal) => {
        #[doc = $docs]
        #[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
        pub struct $name(NonZeroU64);

        impl $name {
            /// Construct a non-zero identifier.
            ///
            /// # Errors
            ///
            /// Returns [`CompositionError::InvalidId`] when `value` is zero.
            pub const fn new(value: u64) -> Result<Self, CompositionError> {
                match NonZeroU64::new(value) {
                    Some(value) => Ok(Self(value)),
                    None => Err(CompositionError::InvalidId),
                }
            }

            /// Return the numeric identifier.
            #[must_use]
            pub const fn get(self) -> u64 {
                self.0.get()
            }
        }
    };
}

composition_id!(GraphicsResourceId, "Identity of one retained graphics resource.");
composition_id!(CompositionId, "Identity of one retained composition model.");
composition_id!(PlacementId, "Identity of one retained graphics placement.");
composition_id!(AnimationId, "Identity of one explicit graphics animation.");

/// Alias for callers that use the shorter resource spelling.
pub type ResourceId = GraphicsResourceId;

/// The kind of resource retained by a composition.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum GraphicsResourceKind {
    /// One media asset, without any implied composition behavior.
    Media,
    /// An explicitly authored static group of resources and placements.
    Composition,
}

impl GraphicsResourceKind {
    /// Compatibility spelling for a static media resource.
    pub const STATIC_MEDIA: Self = Self::Media;
    /// Compatibility spelling for a static composition resource.
    pub const STATIC_COMPOSITION: Self = Self::Composition;
}

/// Human-readable fallback retained when a graphics resource is unavailable.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompositionPlaceholder {
    /// Bounded fallback label.
    pub label: String,
}

/// Alias for the common placeholder spelling.
pub type Placeholder = CompositionPlaceholder;

impl CompositionPlaceholder {
    /// Construct a placeholder label. Admission applies the byte bound.
    pub fn new(label: impl Into<String>) -> Self {
        Self { label: label.into() }
    }

    fn validate(&self) -> CompositionResult<()> {
        if self.label.len() > MAX_COMPOSITION_PLACEHOLDER_BYTES {
            return Err(CompositionError::PlaceholderTooLong);
        }
        Ok(())
    }
}

impl Default for CompositionPlaceholder {
    fn default() -> Self {
        Self::new("graphics unavailable")
    }
}

/// Current explicit state of a retained graphics resource.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GraphicsResourceState {
    /// Resource content is available to a renderer-owned surface.
    Available,
    /// Resource content is unavailable and should use the supplied fallback.
    Placeholder(CompositionPlaceholder),
    /// Resource content is unavailable without a visual fallback.
    Unavailable,
}

impl Default for GraphicsResourceState {
    fn default() -> Self {
        Self::Available
    }
}

/// One explicitly typed graphics resource.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GraphicsResource {
    /// Stable resource identity.
    pub id: GraphicsResourceId,
    /// Whether this is media or a static composition.
    pub kind: GraphicsResourceKind,
    /// Caller-managed replacement revision.
    pub revision: u64,
    /// Explicit availability state; no state is inferred from display.
    pub state: GraphicsResourceState,
}

impl GraphicsResource {
    /// Create an available resource with revision zero.
    #[must_use]
    pub const fn new(id: GraphicsResourceId, kind: GraphicsResourceKind) -> Self {
        Self { id, kind, revision: 0, state: GraphicsResourceState::Available }
    }

    /// Create a media resource.
    #[must_use]
    pub const fn media(id: GraphicsResourceId) -> Self {
        Self::new(id, GraphicsResourceKind::Media)
    }

    /// Create a static composition resource.
    #[must_use]
    pub const fn composition(id: GraphicsResourceId) -> Self {
        Self::new(id, GraphicsResourceKind::Composition)
    }

    /// Return a replacement with an explicit revision and state.
    #[must_use]
    pub const fn with_revision(mut self, revision: u64) -> Self {
        self.revision = revision;
        self
    }

    /// Return a replacement marked unavailable.
    #[must_use]
    pub fn unavailable(mut self) -> Self {
        self.state = GraphicsResourceState::Unavailable;
        self
    }

    /// Return a replacement with a human-readable fallback.
    #[must_use]
    pub fn with_placeholder(mut self, placeholder: CompositionPlaceholder) -> Self {
        self.state = GraphicsResourceState::Placeholder(placeholder);
        self
    }

    fn validate(&self) -> CompositionResult<()> {
        if let GraphicsResourceState::Placeholder(placeholder) = &self.state {
            placeholder.validate()?;
        }
        Ok(())
    }
}

/// Signed placement translation in terminal-cell coordinates.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct PlacementOffset {
    /// Horizontal translation.
    pub x: i32,
    /// Vertical translation.
    pub y: i32,
}

impl PlacementOffset {
    /// Construct a signed translation.
    #[must_use]
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

/// Alias for callers that use the shorter offset spelling.
pub type Offset = PlacementOffset;

/// Alias for callers that name the graphics offset explicitly.
pub type GraphicsOffset = PlacementOffset;

/// Non-negative placement dimensions in terminal cells.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PlacementSize {
    /// Horizontal extent.
    pub width: u32,
    /// Vertical extent.
    pub height: u32,
}

impl PlacementSize {
    /// Construct a non-empty size.
    #[must_use]
    pub const fn new(width: u32, height: u32) -> Self {
        Self { width, height }
    }

    fn validate(self) -> CompositionResult<()> {
        if self.width == 0 || self.height == 0 {
            return Err(CompositionError::InvalidPlacement);
        }
        Ok(())
    }
}

/// Source rectangle used to crop a resource before placement.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CropRect {
    /// Source horizontal origin.
    pub x: u32,
    /// Source vertical origin.
    pub y: u32,
    /// Cropped width.
    pub width: u32,
    /// Cropped height.
    pub height: u32,
}

impl CropRect {
    /// Construct a crop rectangle. Bounds are checked on placement admission.
    #[must_use]
    pub const fn new(x: u32, y: u32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }

    fn validate(self) -> CompositionResult<()> {
        if self.width == 0 || self.height == 0 {
            return Err(CompositionError::InvalidPlacement);
        }
        if self.x.checked_add(self.width).is_none() || self.y.checked_add(self.height).is_none() {
            return Err(CompositionError::InvalidPlacement);
        }
        Ok(())
    }
}

/// Alias for callers that use the shorter crop spelling.
pub type PlacementCrop = CropRect;

/// Anchor used for a relative placement.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PlacementAnchor {
    /// Position relative to the viewport origin.
    Viewport,
    /// Position relative to another placement.
    Placement(PlacementId),
    /// Position relative to a resource-owned origin.
    Resource(GraphicsResourceId),
}

/// Explicit relative placement relation and signed offset.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RelativePlacement {
    /// Anchor whose origin is used.
    pub anchor: PlacementAnchor,
    /// Translation from the anchor origin.
    pub offset: PlacementOffset,
}

impl RelativePlacement {
    /// Construct a relative placement relation.
    #[must_use]
    pub const fn new(anchor: PlacementAnchor, offset: PlacementOffset) -> Self {
        Self { anchor, offset }
    }
}

/// Whether a graphics placement is traversed below or above native text.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum PlacementTextLayer {
    /// Paint the graphics placement below text.
    #[default]
    BelowText,
    /// Paint the graphics placement above text.
    AboveText,
}

impl PlacementTextLayer {
    /// Compatibility spelling for the below-text layer.
    pub const BELOW_TEXT: Self = Self::BelowText;
    /// Compatibility spelling for the above-text layer.
    pub const ABOVE_TEXT: Self = Self::AboveText;
}

/// Alias used by callers that name this relation as a text layer.
pub type TextLayer = PlacementTextLayer;

/// Axis affected by an explicit scroll binding.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum ScrollAxis {
    /// Bind horizontal movement only.
    Horizontal,
    /// Bind vertical movement only.
    Vertical,
    /// Bind both axes.
    #[default]
    Both,
}

/// A placement's explicit relationship to an external scroll owner.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ScrollBinding {
    /// Stable owner identity supplied by the retained scene.
    pub owner_id: u64,
    /// Axes that follow the owner.
    pub axis: ScrollAxis,
}

impl ScrollBinding {
    /// Construct a binding that follows both axes.
    #[must_use]
    pub const fn new(owner_id: u64) -> Self {
        Self { owner_id, axis: ScrollAxis::Both }
    }

    /// Set the bound axes.
    #[must_use]
    pub const fn with_axis(mut self, axis: ScrollAxis) -> Self {
        self.axis = axis;
        self
    }
}

/// Explicit animation loop policy.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum AnimationLoop {
    /// Stop after the final frame.
    Once,
    /// Repeat from the first frame.
    #[default]
    Repeat,
    /// Reverse direction at each endpoint.
    PingPong,
}

/// Explicit animation metadata. A media resource is never treated as
/// animated unless a placement carries this value.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct AnimationSpec {
    /// Stable animation identity.
    pub id: AnimationId,
    /// Number of frames.
    pub frame_count: u32,
    /// Duration of one frame in milliseconds.
    pub frame_duration_ms: u32,
    /// Loop policy.
    pub loop_mode: AnimationLoop,
}

impl AnimationSpec {
    /// Construct explicit animation metadata.
    #[must_use]
    pub const fn new(
        id: AnimationId,
        frame_count: u32,
        frame_duration_ms: u32,
        loop_mode: AnimationLoop,
    ) -> Self {
        Self { id, frame_count, frame_duration_ms, loop_mode }
    }

    fn validate(self) -> CompositionResult<()> {
        if self.frame_count == 0
            || self.frame_count > MAX_COMPOSITION_ANIMATION_FRAMES
            || self.frame_duration_ms == 0
        {
            return Err(CompositionError::InvalidAnimation);
        }
        Ok(())
    }
}

/// One retained placement of one graphics resource.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompositionPlacement {
    /// Stable placement identity.
    pub id: PlacementId,
    /// Resource displayed by this placement.
    pub resource_id: GraphicsResourceId,
    /// Viewport-relative origin.
    pub position: PlacementOffset,
    /// Additional signed source/anchor translation.
    pub offset: PlacementOffset,
    /// Optional destination dimensions.
    pub size: Option<PlacementSize>,
    /// Optional source crop.
    pub crop: Option<CropRect>,
    /// Opacity from fully transparent (`0`) to fully opaque (`255`).
    pub alpha: u8,
    /// Signed paint ordering within the chosen text layer.
    pub z_index: i32,
    /// Explicit relationship with native text.
    pub text_layer: PlacementTextLayer,
    /// Optional anchor relation.
    pub relative: Option<RelativePlacement>,
    /// Optional scroll owner relation.
    pub scroll_binding: Option<ScrollBinding>,
    /// Optional explicit animation.
    pub animation: Option<AnimationSpec>,
    /// Whether this placement participates in interaction.
    pub interactive: bool,
    /// Optional placement-level fallback.
    pub placeholder: Option<CompositionPlaceholder>,
}

/// Alias for callers that use the shorter placement spelling.
pub type Placement = CompositionPlacement;
/// Alias for callers that name the graphics surface explicitly.
pub type GraphicsPlacement = CompositionPlacement;

impl CompositionPlacement {
    /// Create a static, below-text placement at the viewport origin.
    #[must_use]
    pub const fn new(id: PlacementId, resource_id: GraphicsResourceId) -> Self {
        Self {
            id,
            resource_id,
            position: PlacementOffset::new(0, 0),
            offset: PlacementOffset::new(0, 0),
            size: None,
            crop: None,
            alpha: u8::MAX,
            z_index: 0,
            text_layer: PlacementTextLayer::BelowText,
            relative: None,
            scroll_binding: None,
            animation: None,
            interactive: false,
            placeholder: None,
        }
    }

    /// Set the viewport-relative origin.
    #[must_use]
    pub const fn with_position(mut self, position: PlacementOffset) -> Self {
        self.position = position;
        self
    }

    /// Alias for setting the viewport-relative origin.
    #[must_use]
    pub const fn with_origin(self, origin: PlacementOffset) -> Self {
        self.with_position(origin)
    }

    /// Set the signed anchor/source offset.
    #[must_use]
    pub const fn with_offset(mut self, offset: PlacementOffset) -> Self {
        self.offset = offset;
        self
    }

    /// Set destination dimensions.
    #[must_use]
    pub const fn with_size(mut self, size: PlacementSize) -> Self {
        self.size = Some(size);
        self
    }

    /// Set source crop bounds.
    #[must_use]
    pub const fn with_crop(mut self, crop: CropRect) -> Self {
        self.crop = Some(crop);
        self
    }

    /// Set alpha/opacity.
    #[must_use]
    pub const fn with_alpha(mut self, alpha: u8) -> Self {
        self.alpha = alpha;
        self
    }

    /// Set signed z ordering.
    #[must_use]
    pub const fn with_z_index(mut self, z_index: i32) -> Self {
        self.z_index = z_index;
        self
    }

    /// Set the independent above/below-text relation.
    #[must_use]
    pub const fn with_text_layer(mut self, text_layer: PlacementTextLayer) -> Self {
        self.text_layer = text_layer;
        self
    }

    /// Place below text.
    #[must_use]
    pub const fn below_text(self) -> Self {
        self.with_text_layer(PlacementTextLayer::BelowText)
    }

    /// Place above text.
    #[must_use]
    pub const fn above_text(self) -> Self {
        self.with_text_layer(PlacementTextLayer::AboveText)
    }

    /// Set an explicit relative anchor.
    #[must_use]
    pub const fn with_relative(mut self, relative: RelativePlacement) -> Self {
        self.relative = Some(relative);
        self
    }

    /// Set a scroll binding.
    #[must_use]
    pub const fn with_scroll_binding(mut self, binding: ScrollBinding) -> Self {
        self.scroll_binding = Some(binding);
        self
    }

    /// Set explicit animation metadata.
    #[must_use]
    pub const fn with_animation(mut self, animation: AnimationSpec) -> Self {
        self.animation = Some(animation);
        self
    }

    /// Mark this placement as interactive or static.
    #[must_use]
    pub const fn with_interactive(mut self, interactive: bool) -> Self {
        self.interactive = interactive;
        self
    }

    /// Set an explicit placement fallback.
    #[must_use]
    pub fn with_placeholder(mut self, placeholder: CompositionPlaceholder) -> Self {
        self.placeholder = Some(placeholder);
        self
    }

    fn validate(&self) -> CompositionResult<()> {
        if let Some(size) = self.size {
            size.validate()?;
        }
        if let Some(crop) = self.crop {
            crop.validate()?;
        }
        if let Some(animation) = self.animation {
            animation.validate()?;
        }
        if let Some(placeholder) = &self.placeholder {
            placeholder.validate()?;
        }
        if let Some(relative) = self.relative {
            if let PlacementAnchor::Placement(id) = relative.anchor {
                if id == self.id {
                    return Err(CompositionError::InvalidPlacement);
                }
            }
        }
        Ok(())
    }
}

/// Fields that can be changed without replacing a placement identity.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct PlacementUpdate {
    /// Replacement viewport-relative origin.
    pub position: Option<PlacementOffset>,
    /// Replacement signed offset.
    pub offset: Option<PlacementOffset>,
    /// Replacement destination dimensions.
    pub size: Option<Option<PlacementSize>>,
    /// Replacement source crop.
    pub crop: Option<Option<CropRect>>,
    /// Replacement alpha.
    pub alpha: Option<u8>,
    /// Replacement signed z ordering.
    pub z_index: Option<i32>,
    /// Replacement text relation.
    pub text_layer: Option<PlacementTextLayer>,
    /// Replacement relative relation.
    pub relative: Option<Option<RelativePlacement>>,
    /// Replacement scroll binding.
    pub scroll_binding: Option<Option<ScrollBinding>>,
    /// Replacement explicit animation.
    pub animation: Option<Option<AnimationSpec>>,
    /// Replacement interaction flag.
    pub interactive: Option<bool>,
    /// Replacement fallback.
    pub placeholder: Option<Option<CompositionPlaceholder>>,
}

impl PlacementUpdate {
    /// Construct an update that moves one placement.
    #[must_use]
    pub fn move_to(position: PlacementOffset) -> Self {
        Self { position: Some(position), ..Self::empty() }
    }

    /// Construct an empty update.
    #[must_use]
    pub const fn empty() -> Self {
        Self {
            position: None,
            offset: None,
            size: None,
            crop: None,
            alpha: None,
            z_index: None,
            text_layer: None,
            relative: None,
            scroll_binding: None,
            animation: None,
            interactive: None,
            placeholder: None,
        }
    }

    fn apply(self, placement: &mut CompositionPlacement) -> CompositionResult<()> {
        if let Some(position) = self.position {
            placement.position = position;
        }
        if let Some(offset) = self.offset {
            placement.offset = offset;
        }
        if let Some(size) = self.size {
            placement.size = size;
        }
        if let Some(crop) = self.crop {
            placement.crop = crop;
        }
        if let Some(alpha) = self.alpha {
            placement.alpha = alpha;
        }
        if let Some(z_index) = self.z_index {
            placement.z_index = z_index;
        }
        if let Some(text_layer) = self.text_layer {
            placement.text_layer = text_layer;
        }
        if let Some(relative) = self.relative {
            placement.relative = relative;
        }
        if let Some(scroll_binding) = self.scroll_binding {
            placement.scroll_binding = scroll_binding;
        }
        if let Some(animation) = self.animation {
            placement.animation = animation;
        }
        if let Some(interactive) = self.interactive {
            placement.interactive = interactive;
        }
        if let Some(placeholder) = self.placeholder {
            placement.placeholder = placeholder;
        }
        placement.validate()
    }
}

/// Errors returned by the retained composition model.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompositionError {
    /// An identifier was zero.
    InvalidId,
    /// A resource or placement identity was already retained.
    DuplicateId,
    /// A referenced resource or placement was not retained.
    MissingReference,
    /// A resource cannot be deleted while a placement still refers to it.
    ResourceInUse,
    /// A placement cannot be deleted while another placement anchors to it.
    AnchorInUse,
    /// Relative placement anchors form a cycle.
    RelativeCycle,
    /// A placement geometry or relation is invalid.
    InvalidPlacement,
    /// Animation metadata is empty or exceeds the configured bound.
    InvalidAnimation,
    /// A placeholder exceeds its admitted byte bound.
    PlaceholderTooLong,
    /// The configured resource or placement bound was exceeded.
    CapacityExceeded,
}

impl fmt::Display for CompositionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let message = match self {
            Self::InvalidId => "composition identifier must be non-zero",
            Self::DuplicateId => "composition identifier is already retained",
            Self::MissingReference => "composition reference is not retained",
            Self::ResourceInUse => "graphics resource is still used by a placement",
            Self::AnchorInUse => "placement is still used as a relative anchor",
            Self::RelativeCycle => "relative placement anchors form a cycle",
            Self::InvalidPlacement => "placement geometry or relation is invalid",
            Self::InvalidAnimation => "animation metadata is invalid",
            Self::PlaceholderTooLong => "composition placeholder exceeds its byte bound",
            Self::CapacityExceeded => "composition resource or placement capacity exceeded",
        };
        formatter.write_str(message)
    }
}

impl std::error::Error for CompositionError {}

/// Result returned by composition model operations.
pub type CompositionResult<T> = Result<T, CompositionError>;

/// Retained graphics resources and placements, without rendering behavior.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct CompositionModel {
    resources: BTreeMap<GraphicsResourceId, GraphicsResource>,
    placements: BTreeMap<PlacementId, CompositionPlacement>,
    revision: u64,
}

/// Alias for callers that use `Composition` as the model name.
pub type Composition = CompositionModel;

impl CompositionModel {
    /// Create an empty model.
    #[must_use]
    pub const fn new() -> Self {
        Self { resources: BTreeMap::new(), placements: BTreeMap::new(), revision: 0 }
    }

    /// Return the monotonically increasing model revision.
    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Return the number of retained resources.
    #[must_use]
    pub fn resource_count(&self) -> usize {
        self.resources.len()
    }

    /// Return the number of retained placements.
    #[must_use]
    pub fn placement_count(&self) -> usize {
        self.placements.len()
    }

    /// Return one resource by identity.
    #[must_use]
    pub fn resource(&self, id: GraphicsResourceId) -> Option<&GraphicsResource> {
        self.resources.get(&id)
    }

    /// Return one placement by identity.
    #[must_use]
    pub fn placement(&self, id: PlacementId) -> Option<&CompositionPlacement> {
        self.placements.get(&id)
    }

    /// Iterate resources in stable identity order.
    pub fn resources(&self) -> impl Iterator<Item = &GraphicsResource> {
        self.resources.values()
    }

    /// Iterate placements in stable identity order.
    pub fn placements(&self) -> impl Iterator<Item = &CompositionPlacement> {
        self.placements.values()
    }

    /// Insert a new resource without inferring any other capability.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid metadata, a duplicate ID, or a full model.
    pub fn insert_resource(&mut self, resource: GraphicsResource) -> CompositionResult<bool> {
        resource.validate()?;
        if self.resources.len() >= MAX_COMPOSITION_RESOURCES {
            return Err(CompositionError::CapacityExceeded);
        }
        if self.resources.contains_key(&resource.id) {
            return Err(CompositionError::DuplicateId);
        }
        self.resources.insert(resource.id, resource);
        self.bump_revision();
        Ok(true)
    }

    /// Replace an existing resource while preserving references to its ID.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid metadata or an unknown resource ID.
    pub fn replace_resource(&mut self, resource: GraphicsResource) -> CompositionResult<bool> {
        resource.validate()?;
        if !self.resources.contains_key(&resource.id) {
            return Err(CompositionError::MissingReference);
        }
        self.resources.insert(resource.id, resource);
        self.bump_revision();
        Ok(true)
    }

    /// Delete an unused resource explicitly.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource is unknown or still referenced by a
    /// placement.
    pub fn delete_resource(&mut self, id: GraphicsResourceId) -> CompositionResult<bool> {
        if self.placements.values().any(|placement| placement.resource_id == id) {
            return Err(CompositionError::ResourceInUse);
        }
        if self.resources.remove(&id).is_none() {
            return Err(CompositionError::MissingReference);
        }
        self.bump_revision();
        Ok(true)
    }

    /// Alias for explicit resource deletion.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::delete_resource`].
    pub fn remove_resource(&mut self, id: GraphicsResourceId) -> CompositionResult<bool> {
        self.delete_resource(id)
    }

    /// Insert a placement whose resource and relative references are retained.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid placement data, duplicate IDs, missing
    /// references, or a full model.
    pub fn insert_placement(&mut self, placement: CompositionPlacement) -> CompositionResult<bool> {
        placement.validate()?;
        if self.placements.len() >= MAX_COMPOSITION_PLACEMENTS {
            return Err(CompositionError::CapacityExceeded);
        }
        if self.placements.contains_key(&placement.id) {
            return Err(CompositionError::DuplicateId);
        }
        self.validate_references(&placement)?;
        self.validate_relative_graph(&placement)?;
        self.placements.insert(placement.id, placement);
        self.bump_revision();
        Ok(true)
    }

    /// Replace a placement while preserving its identity and references.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid placement data or unknown references.
    pub fn replace_placement(
        &mut self,
        placement: CompositionPlacement,
    ) -> CompositionResult<bool> {
        placement.validate()?;
        if !self.placements.contains_key(&placement.id) {
            return Err(CompositionError::MissingReference);
        }
        self.validate_references(&placement)?;
        self.validate_relative_graph(&placement)?;
        self.placements.insert(placement.id, placement);
        self.bump_revision();
        Ok(true)
    }

    /// Apply an explicit update to one placement.
    ///
    /// # Errors
    ///
    /// Returns an error for an unknown placement, invalid update data, or
    /// missing references.
    pub fn update_placement(
        &mut self,
        id: PlacementId,
        update: PlacementUpdate,
    ) -> CompositionResult<bool> {
        let mut placement =
            self.placements.get(&id).cloned().ok_or(CompositionError::MissingReference)?;
        update.apply(&mut placement)?;
        self.validate_references(&placement)?;
        self.validate_relative_graph(&placement)?;
        self.placements.insert(id, placement);
        self.bump_revision();
        Ok(true)
    }

    /// Move one placement to a signed viewport-relative origin.
    ///
    /// # Errors
    ///
    /// Returns an error when `id` is unknown.
    pub fn move_placement(
        &mut self,
        id: PlacementId,
        position: PlacementOffset,
    ) -> CompositionResult<bool> {
        self.update_placement(id, PlacementUpdate::move_to(position))
    }

    /// Delete one placement.
    ///
    /// # Errors
    ///
    /// Returns an error when `id` is unknown.
    pub fn delete_placement(&mut self, id: PlacementId) -> CompositionResult<bool> {
        if !self.placements.contains_key(&id) {
            return Err(CompositionError::MissingReference);
        }
        if self.placements.values().any(|placement| {
            placement.relative.is_some_and(|relative| {
                matches!(relative.anchor, PlacementAnchor::Placement(anchor) if anchor == id)
            })
        }) {
            return Err(CompositionError::AnchorInUse);
        }
        if self.placements.remove(&id).is_none() {
            return Err(CompositionError::MissingReference);
        }
        self.bump_revision();
        Ok(true)
    }

    /// Alias for explicit placement deletion.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::delete_placement`].
    pub fn remove_placement(&mut self, id: PlacementId) -> CompositionResult<bool> {
        self.delete_placement(id)
    }

    fn validate_references(&self, placement: &CompositionPlacement) -> CompositionResult<()> {
        if !self.resources.contains_key(&placement.resource_id) {
            return Err(CompositionError::MissingReference);
        }
        if let Some(relative) = placement.relative {
            match relative.anchor {
                PlacementAnchor::Viewport => {}
                PlacementAnchor::Placement(id) => {
                    if !self.placements.contains_key(&id) {
                        return Err(CompositionError::MissingReference);
                    }
                }
                PlacementAnchor::Resource(id) => {
                    if !self.resources.contains_key(&id) {
                        return Err(CompositionError::MissingReference);
                    }
                }
            }
        }
        Ok(())
    }

    fn validate_relative_graph(&self, candidate: &CompositionPlacement) -> CompositionResult<()> {
        let mut ids = self.placements.keys().copied().collect::<Vec<_>>();
        if !self.placements.contains_key(&candidate.id) {
            ids.push(candidate.id);
        }
        let mut states = BTreeMap::new();
        for start in ids {
            if states.contains_key(&start) {
                continue;
            }
            let mut path = Vec::new();
            let mut current = start;
            loop {
                match states.get(&current) {
                    Some(true) => return Err(CompositionError::RelativeCycle),
                    Some(false) => break,
                    None => {
                        states.insert(current, true);
                        path.push(current);
                    }
                }
                let Some(next) = self.relative_anchor(current, candidate) else {
                    break;
                };
                current = next;
            }
            for id in path {
                states.insert(id, false);
            }
        }
        Ok(())
    }

    fn relative_anchor(
        &self,
        id: PlacementId,
        candidate: &CompositionPlacement,
    ) -> Option<PlacementId> {
        let placement = if id == candidate.id { candidate } else { self.placements.get(&id)? };
        match placement.relative.map(|relative| relative.anchor) {
            Some(PlacementAnchor::Placement(anchor)) => Some(anchor),
            Some(PlacementAnchor::Viewport | PlacementAnchor::Resource(_)) | None => None,
        }
    }

    fn bump_revision(&mut self) {
        self.revision = self.revision.saturating_add(1);
    }
}
