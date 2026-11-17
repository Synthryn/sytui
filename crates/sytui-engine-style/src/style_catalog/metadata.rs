use super::{DirtyFlags, StyleFallbackCategory};

/// A closed family of `StyleIR` properties.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StylePropertyFamily {
    /// Width, height, min/max, display, and box-sizing properties.
    Sizing,
    /// Flow, flex, positioning, and alignment properties.
    Flow,
    /// Grid track and placement properties.
    Grid,
    /// Margin, padding, and inter-item spacing properties.
    Spacing,
    /// Clipping and terminal scroll-region properties.
    Overflow,
    /// Terminal-safe text measurement and typography properties.
    Typography,
    /// Native cell metrics, glyph policy, and selection properties.
    TerminalCell,
    /// Cell-representable border geometry and color properties.
    Border,
    /// Native caret and terminal cursor properties.
    Cursor,
    /// Cross-backend colors and visual paint intents.
    Paint,
    /// Local interaction state and pointer policy.
    Interaction,
    /// Viewport and container query inputs.
    Responsive,
    /// Feature-level terminal capability observations.
    Capability,
    /// Transport and multiplexer route observations.
    Route,
    /// Bounded transition and animation declarations.
    Motion,
}

impl StylePropertyFamily {
    /// Return the stable manifest spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Sizing => "sizing",
            Self::Flow => "flow",
            Self::Grid => "grid",
            Self::Spacing => "spacing",
            Self::Overflow => "overflow",
            Self::Typography => "typography",
            Self::TerminalCell => "terminal-cell",
            Self::Border => "border",
            Self::Cursor => "cursor",
            Self::Paint => "paint",
            Self::Interaction => "interaction",
            Self::Responsive => "responsive",
            Self::Capability => "capability",
            Self::Route => "route",
            Self::Motion => "motion",
        }
    }
}

/// Semantic terminal color default used when a concrete RGBA value would lose
/// the terminal's configured default or a theme token.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleColor {
    /// Use the terminal's current default foreground/background color.
    TerminalDefault,
    /// Resolve a named theme token through the Rust style resolver.
    Token(&'static str),
}

impl Default for StyleColor {
    fn default() -> Self {
        Self::TerminalDefault
    }
}

impl StyleColor {
    /// Return the stable manifest spelling.
    #[must_use]
    pub fn as_str(self) -> String {
        match self {
            Self::TerminalDefault => String::from("terminal-default"),
            Self::Token(token) => format!("token:{token}"),
        }
    }

    /// Return the complete semantic color reference.
    #[must_use]
    pub fn manifest_value(self) -> String {
        self.as_str()
    }

    /// Return the referenced token, when this is a token color.
    #[must_use]
    pub const fn token(self) -> Option<&'static str> {
        match self {
            Self::TerminalDefault => None,
            Self::Token(token) => Some(token),
        }
    }
}

/// Work invalidated when a property changes.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleInvalidation {
    /// No retained work is invalidated. Used for explicit unsupported values.
    None,
    /// Layout geometry must be recomputed.
    Layout,
    /// Text measurement or wrapping must be recomputed.
    Text,
    /// Cell or paint materialization must be recomputed.
    Paint,
    /// Layout and text measurement both depend on the value.
    LayoutText,
    /// Layout and paint both depend on the value.
    LayoutPaint,
    /// Text and paint both depend on the value.
    TextPaint,
    /// Accessibility and pointer geometry both depend on the value.
    SemanticsHitTest,
    /// Paint, accessibility, and pointer geometry all depend on the value.
    PaintSemanticsHitTest,
    /// Layout, text, and paint all depend on the value.
    LayoutTextPaint,
    /// A runtime context predicate can affect every retained result.
    AllContext,
}

impl StyleInvalidation {
    /// Return the retained invalidation flags for this class.
    #[must_use]
    pub const fn flags(self) -> DirtyFlags {
        match self {
            Self::None => DirtyFlags::NONE,
            Self::Layout => DirtyFlags::LAYOUT.union(DirtyFlags::PAINT).union(DirtyFlags::HIT_TEST),
            Self::Text => DirtyFlags::TEXT.union(DirtyFlags::PAINT).union(DirtyFlags::HIT_TEST),
            Self::Paint => DirtyFlags::PAINT,
            Self::LayoutText | Self::LayoutTextPaint => DirtyFlags::LAYOUT
                .union(DirtyFlags::TEXT)
                .union(DirtyFlags::PAINT)
                .union(DirtyFlags::HIT_TEST),
            Self::LayoutPaint => {
                DirtyFlags::LAYOUT.union(DirtyFlags::PAINT).union(DirtyFlags::HIT_TEST)
            }
            Self::TextPaint => {
                DirtyFlags::TEXT.union(DirtyFlags::PAINT).union(DirtyFlags::HIT_TEST)
            }
            Self::SemanticsHitTest => DirtyFlags::SEMANTICS.union(DirtyFlags::HIT_TEST),
            Self::PaintSemanticsHitTest => {
                DirtyFlags::PAINT.union(DirtyFlags::SEMANTICS).union(DirtyFlags::HIT_TEST)
            }
            Self::AllContext => DirtyFlags::LAYOUT
                .union(DirtyFlags::TEXT)
                .union(DirtyFlags::PAINT)
                .union(DirtyFlags::SEMANTICS)
                .union(DirtyFlags::HIT_TEST),
        }
    }

    /// Return the stable manifest spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Layout => "layout",
            Self::Text => "text",
            Self::Paint => "paint",
            Self::LayoutText => "layout-text",
            Self::LayoutPaint => "layout-paint",
            Self::TextPaint => "text-paint",
            Self::SemanticsHitTest => "semantics-hit-test",
            Self::PaintSemanticsHitTest => "paint-semantics-hit-test",
            Self::LayoutTextPaint => "layout-text-paint",
            Self::AllContext => "layout-text-paint-semantics-hit-test",
        }
    }
}

/// Alias emphasizing that an invalidation value is a property class.
pub type StyleInvalidationClass = StyleInvalidation;

impl From<StyleInvalidation> for DirtyFlags {
    fn from(value: StyleInvalidation) -> Self {
        value.flags()
    }
}

/// Minimum independently observed capability needed for the strongest
/// lowering of one accepted property.  The value is a feature predicate, not
/// a terminal-brand check; lower tiers use the entry's fallback category.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleCapabilityRequirement {
    /// The property is representable by the ordinary cell path.
    #[default]
    None,
    /// Direct truecolor output is useful for the requested value.
    TrueColor,
    /// Pointer/mouse evidence is required to evaluate the state.
    Mouse,
    /// Measured cell and window pixel dimensions are required.
    PixelGeometry,
    /// Synchronized output is required for the strongest update behavior.
    SynchronizedOutput,
    /// A static media transfer path is required.
    Media,
    /// Alpha, clipping, or stacking requires composited media.
    CompositedMedia,
    /// Placement updates or animation require interactive graphics.
    InteractiveGraphics,
    /// The property is meaningful only on an explicitly observed remote route.
    RemoteSession,
}

impl StyleCapabilityRequirement {
    /// Every capability predicate in deterministic manifest order.
    pub const ALL: [Self; 9] = [
        Self::None,
        Self::TrueColor,
        Self::Mouse,
        Self::PixelGeometry,
        Self::SynchronizedOutput,
        Self::Media,
        Self::CompositedMedia,
        Self::InteractiveGraphics,
        Self::RemoteSession,
    ];

    /// Return the stable manifest spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::TrueColor => "truecolor",
            Self::Mouse => "mouse",
            Self::PixelGeometry => "pixel-geometry",
            Self::SynchronizedOutput => "synchronized-output",
            Self::Media => "media",
            Self::CompositedMedia => "composited-media",
            Self::InteractiveGraphics => "interactive-graphics",
            Self::RemoteSession => "remote-session",
        }
    }
}

/// Compatibility spelling for callers that call the field a capability.
pub type StyleCapability = StyleCapabilityRequirement;

/// Compatibility spelling for callers that call fallback the degradation
/// category.
pub type StyleDegradationCategory = StyleFallbackCategory;

/// Whether a catalog entry is accepted by SyTUI or is retained only as an
/// explicit diagnostic boundary for a browser/document property.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleSupport {
    /// The property has a SyTUI-defined meaning.
    Accepted,
    /// The property is intentionally not implemented by the terminal engine.
    Unsupported(String),
}

impl StyleSupport {
    /// Return whether this entry has a SyTUI-defined meaning.
    #[must_use]
    pub const fn is_supported(&self) -> bool {
        matches!(self, Self::Accepted)
    }

    /// Return the stable support category.
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Accepted => "accepted",
            Self::Unsupported(_) => "unsupported",
        }
    }

    /// Return the explicit unsupported reason, when present.
    #[must_use]
    pub fn reason(&self) -> Option<&str> {
        match self {
            Self::Accepted => None,
            Self::Unsupported(reason) => Some(reason),
        }
    }
}

/// Additional value restriction applied by the `StyleIR` catalog.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleCatalogValuePolicy {
    /// The registry schema is sufficient for this property.
    Registry,
    /// Spacing lengths may be fixed cells or percentages, but not auto/flex.
    FixedPercentLength,
    /// Positioning lengths may be fixed cells, percentages, or auto values.
    PositionLength,
    /// Border/offset lengths are fixed cell values only.
    FixedLength,
    /// Text is parsed as a bounded grid track list.
    GridTrackList,
    /// Fractions must be strictly positive.
    PositiveFraction,
    /// Bounded terminal gradient source syntax.
    Gradient,
    /// Bounded terminal shadow source syntax.
    Shadow,
    /// Bounded transform source syntax.
    Transform,
    /// Bounded transition property list syntax.
    TransitionProperty,
    /// Bounded animation identifier syntax.
    AnimationName,
}

impl StyleCatalogValuePolicy {
    /// Return the stable manifest spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Registry => "registry",
            Self::FixedPercentLength => "fixed-percent-length",
            Self::PositionLength => "position-length",
            Self::FixedLength => "fixed-length",
            Self::GridTrackList => "grid-track-list",
            Self::PositiveFraction => "positive-fraction",
            Self::Gradient => "gradient",
            Self::Shadow => "shadow",
            Self::Transform => "transform",
            Self::TransitionProperty => "transition-property",
            Self::AnimationName => "animation-name",
        }
    }
}

/// Highest rendering tier currently executable for one style property.
///
/// Opacity uses `CompositedMedia` because non-opaque values require a
/// `PaintIR` compositor and have no ANSI cell outcome.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StylePaintRichOutcome {
    /// The property is represented by the portable cell path.
    Cell,
    /// The property needs the enhanced cell path, but no graphics protocol.
    EnhancedCell,
    /// A bounded static media lowering represents the property.
    Media,
    /// A bounded composited-media lowering represents the property.
    CompositedMedia,
    /// A placement-aware interactive graphics lowering represents the property.
    InteractiveGraphics,
    /// No current rich lowering accepts the property.
    Unsupported,
}

impl StylePaintRichOutcome {
    /// Every rich outcome in stable tier order.
    pub const ALL: [Self; 6] = [
        Self::Cell,
        Self::EnhancedCell,
        Self::Media,
        Self::CompositedMedia,
        Self::InteractiveGraphics,
        Self::Unsupported,
    ];

    /// Return the stable manifest spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Cell => "cell",
            Self::EnhancedCell => "enhanced-cell",
            Self::Media => "media",
            Self::CompositedMedia => "composited-media",
            Self::InteractiveGraphics => "interactive-graphics",
            Self::Unsupported => "unsupported",
        }
    }

    /// Return whether a current lowering exists.
    #[must_use]
    pub const fn is_supported(self) -> bool {
        !matches!(self, Self::Unsupported)
    }

    /// Return whether the outcome uses an optional graphics tier.
    #[must_use]
    pub const fn is_graphics(self) -> bool {
        matches!(self, Self::Media | Self::CompositedMedia | Self::InteractiveGraphics)
    }
}

/// Cell-tier result for one style property.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StylePaintCellOutcome {
    /// The value is represented directly without changing its meaning.
    Direct,
    /// The value is retained through a deterministic visual approximation.
    Approximation,
    /// No safe cell representation is available.
    Unsupported,
}

impl StylePaintCellOutcome {
    /// Every cell outcome in stable order.
    pub const ALL: [Self; 3] = [Self::Direct, Self::Approximation, Self::Unsupported];

    /// Return the stable manifest spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Direct => "direct",
            Self::Approximation => "approximation",
            Self::Unsupported => "unsupported",
        }
    }

    /// Return whether the cell tier can represent the value.
    #[must_use]
    pub const fn is_supported(self) -> bool {
        !matches!(self, Self::Unsupported)
    }

    /// Return whether the cell result intentionally approximates the value.
    #[must_use]
    pub const fn is_approximation(self) -> bool {
        matches!(self, Self::Approximation)
    }
}

/// Stable reason code explaining a style-to-paint lowering decision.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StylePaintReasonCode {
    /// The value is represented directly by cells.
    DirectCell,
    /// Rounded geometry is represented by the cell fallback.
    RoundedCellApproximation,
    /// Opacity is preblended against the cell backdrop.
    OpacityCellApproximation,
    /// Opacity requires a compositor and is rejected by ANSI-only cells.
    OpacityCellUnsupported,
    /// Text decoration/style is represented by terminal attributes.
    TextCellApproximation,
    /// Focus rings use the enhanced cell border/glyph approximation.
    FocusRingCellApproximation,
    /// The style gradient value has no current typed rich lowering.
    GradientUnavailable,
    /// The style shadow value has no current typed rich lowering.
    ShadowUnavailable,
    /// The style transform value has no current typed rich lowering.
    TransformUnavailable,
    /// Motion declarations have no current typed runtime timeline.
    AnimationUnavailable,
    /// The property is not part of the executable `StyleIR` subset.
    UnsupportedProperty,
    /// Cell output keeps the owning solid background instead of gradient samples.
    GradientCellBackground,
    /// Cell output omits the shadow; rich output retains its bounded effect.
    ShadowCellOmitted,
}

impl StylePaintReasonCode {
    /// Every reason code in stable declaration order.
    pub const ALL: [Self; 13] = [
        Self::DirectCell,
        Self::RoundedCellApproximation,
        Self::OpacityCellApproximation,
        Self::OpacityCellUnsupported,
        Self::TextCellApproximation,
        Self::FocusRingCellApproximation,
        Self::GradientUnavailable,
        Self::ShadowUnavailable,
        Self::TransformUnavailable,
        Self::AnimationUnavailable,
        Self::UnsupportedProperty,
        Self::GradientCellBackground,
        Self::ShadowCellOmitted,
    ];

    /// Return the stable machine-readable code.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::DirectCell => "direct-cell",
            Self::RoundedCellApproximation => "rounded-cell-approximation",
            Self::OpacityCellApproximation => "opacity-cell-approximation",
            Self::OpacityCellUnsupported => "opacity-cell-unsupported",
            Self::TextCellApproximation => "text-cell-approximation",
            Self::FocusRingCellApproximation => "focus-ring-cell-approximation",
            Self::GradientUnavailable => "gradient-unavailable",
            Self::ShadowUnavailable => "shadow-unavailable",
            Self::TransformUnavailable => "transform-unavailable",
            Self::AnimationUnavailable => "animation-unavailable",
            Self::UnsupportedProperty => "unsupported-property",
            Self::GradientCellBackground => "gradient-cell-background",
            Self::ShadowCellOmitted => "shadow-cell-omitted",
        }
    }

    /// Return the bounded human-readable explanation for this code.
    #[must_use]
    pub const fn explanation(self) -> &'static str {
        match self {
            Self::GradientCellBackground => {
                "cell output uses the owning solid background instead of gradient samples"
            }
            Self::ShadowCellOmitted => {
                "cell output omits the shadow; rich output retains its bounded effect"
            }
            Self::DirectCell => "represented directly by terminal cells",
            Self::RoundedCellApproximation => {
                "rounded geometry uses the deterministic cell approximation"
            }
            Self::OpacityCellApproximation => {
                "opacity is preblended or quantized against the owned cell backdrop"
            }
            Self::OpacityCellUnsupported => {
                "opacity requires a PaintIR compositor; ANSI cells reject values below 100%"
            }
            Self::TextCellApproximation => {
                "text styling uses the terminal attribute or glyph approximation"
            }
            Self::FocusRingCellApproximation => {
                "focus decoration uses the enhanced-cell border and glyph approximation"
            }
            Self::GradientUnavailable => {
                "style gradient syntax has no current typed rich PaintIR lowering"
            }
            Self::ShadowUnavailable => {
                "style shadow syntax has no current typed rich PaintIR lowering"
            }
            Self::TransformUnavailable => {
                "style transform syntax has no current typed rich PaintIR lowering"
            }
            Self::AnimationUnavailable => {
                "style animation syntax has no current typed runtime timeline"
            }
            Self::UnsupportedProperty => {
                "the property is outside the executable StyleIR paint subset"
            }
        }
    }

    /// Alias for [`Self::as_str`] used by diagnostic consumers.
    #[must_use]
    pub const fn code(self) -> &'static str {
        self.as_str()
    }
}

/// Complete style-to-paint lowering coverage for one catalog entry.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StylePaintDegradation {
    rich: StylePaintRichOutcome,
    cell: StylePaintCellOutcome,
    capability: StyleCapabilityRequirement,
    reason: StylePaintReasonCode,
}

impl StylePaintDegradation {
    /// Construct one explicit lowering record.
    #[must_use]
    pub const fn new(
        rich: StylePaintRichOutcome,
        cell: StylePaintCellOutcome,
        capability: StyleCapabilityRequirement,
        reason: StylePaintReasonCode,
    ) -> Self {
        Self { rich, cell, capability, reason }
    }

    /// Return the highest executable rich outcome.
    #[must_use]
    pub const fn rich(self) -> StylePaintRichOutcome {
        self.rich
    }

    /// Alias for [`Self::rich`] used by manifest consumers.
    #[must_use]
    pub const fn rich_outcome(self) -> StylePaintRichOutcome {
        self.rich()
    }

    /// Return the safe cell-tier result.
    #[must_use]
    pub const fn cell(self) -> StylePaintCellOutcome {
        self.cell
    }

    /// Alias for [`Self::cell`] used by manifest consumers.
    #[must_use]
    pub const fn cell_outcome(self) -> StylePaintCellOutcome {
        self.cell()
    }

    /// Return the capability predicate required by the rich outcome.
    #[must_use]
    pub const fn capability(self) -> StyleCapabilityRequirement {
        self.capability
    }

    /// Alias for [`Self::capability`] used by requirement consumers.
    #[must_use]
    pub const fn required_capability(self) -> StyleCapabilityRequirement {
        self.capability()
    }

    /// Return the stable reason enum.
    #[must_use]
    pub const fn reason(self) -> StylePaintReasonCode {
        self.reason
    }

    /// Return the stable reason code spelling.
    #[must_use]
    pub const fn reason_code(self) -> &'static str {
        self.reason.as_str()
    }

    /// Return the bounded explanation for the lowering decision.
    #[must_use]
    pub const fn reason_text(self) -> &'static str {
        self.reason.explanation()
    }
}

/// Compatibility spelling for rich style outcomes.
pub type StyleRichOutcome = StylePaintRichOutcome;
/// Compatibility spelling for cell style outcomes.
pub type StyleCellOutcome = StylePaintCellOutcome;
/// Compatibility spelling for style degradation records.
pub type StylePaintCoverage = StylePaintDegradation;

impl StylePropertyFamily {
    /// Stable family order used by the manifest and completeness checks.
    pub const ALL: [Self; 15] = [
        Self::Sizing,
        Self::Flow,
        Self::Grid,
        Self::Spacing,
        Self::Overflow,
        Self::Typography,
        Self::TerminalCell,
        Self::Border,
        Self::Cursor,
        Self::Paint,
        Self::Interaction,
        Self::Responsive,
        Self::Capability,
        Self::Route,
        Self::Motion,
    ];
}
