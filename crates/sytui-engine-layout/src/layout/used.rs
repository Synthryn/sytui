//! Reads the lengths one box was laid out with from the retained solve, without solving again.

use super::model::{LayoutInset, LayoutLength, LayoutNode, LayoutPlacement, LayoutPosition};
use super::solver::share;
use super::style::{LayoutCalcProperty, LayoutContentSize, LayoutDisplay};
use super::units::LayoutUnits;
use super::work::{LayoutCache, LayoutSnapshot};

/// What a length property of a laid-out box came to.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LayoutUsedLength {
    /// A length in the units of the solve; negative only for margins and insets.
    Units(i64),
    /// The word that decides instead of a length, such as `auto` or `none`.
    Keyword(&'static str),
}

/// One box of the retained solve.
#[derive(Clone, Copy, Debug)]
pub struct LayoutUsedBox<'a> {
    cache: &'a LayoutCache,
    snapshot: &'a LayoutSnapshot,
    node: &'a LayoutNode,
    placement: &'a LayoutPlacement,
    /// Whether the box or one around it is `display: none`, so that it has no size.
    hidden: bool,
}

/// What a percentage is a share of.
#[derive(Clone, Copy)]
enum Basis {
    Length(u32),
    /// A height that follows the content, of which CSS takes no share.
    Content,
}

impl LayoutCache {
    /// The box of a node in the retained solve, shown or clipped away.
    #[must_use]
    pub fn used_box(&self, id: u64, generation: u64) -> Option<LayoutUsedBox<'_>> {
        let snapshot = self.snapshot.as_ref()?;
        let node = self.node(id, generation)?;
        let overlay =
            snapshot.result.placements.iter().find(|at| at.is_overlay && at.owner_id == Some(id));
        let placement = match overlay {
            Some(placement) => placement,
            None => self.placement(id)?,
        };
        let mut hidden = node.display == LayoutDisplay::None;
        let mut at = placement.owner_id.filter(|_| !node.is_viewport_rooted());
        while let Some(owner) = at.filter(|_| !hidden) {
            let owner = self.placement(owner)?;
            let around = self.node(owner.id, owner.generation)?;
            hidden = around.display == LayoutDisplay::None;
            at = owner.owner_id.filter(|_| !around.is_viewport_rooted());
        }
        Some(LayoutUsedBox { cache: self, snapshot, node, placement, hidden })
    }

    fn placement(&self, id: u64) -> Option<&LayoutPlacement> {
        self.snapshot.as_ref()?.result.placements.get(self.placement_index(id)?)
    }

    /// Where the placement of the node `id` stands among those of the retained layout.
    #[must_use]
    pub fn placement_index(&self, id: u64) -> Option<usize> {
        Some(self.snapshot.as_ref()?.places.range(id)?.start)
    }

    /// Where the placements of the node `id` and of everything in it stand, one after another.
    #[must_use]
    pub fn placement_range(&self, id: u64) -> Option<std::ops::Range<usize>> {
        self.snapshot.as_ref()?.places.range(id)
    }
}

impl LayoutUsedBox<'_> {
    /// The node as it was laid out.
    #[must_use]
    pub const fn node(&self) -> &LayoutNode {
        self.node
    }

    /// What the lengths are counted in.
    #[must_use]
    pub const fn units(&self) -> LayoutUnits {
        self.snapshot.request.units
    }

    /// The width inside padding and border; `None` without a box.
    #[must_use]
    pub fn content_width(&self) -> Option<u32> {
        (!self.hidden).then_some(self.placement.content_rect.width)
    }

    /// What `property` came to, percentages and `calc()` included; `None` where only a box that
    /// is not there would tell.
    #[must_use]
    pub fn length(&self, property: LayoutCalcProperty) -> Option<LayoutUsedLength> {
        use LayoutCalcProperty as P;
        use LayoutUsedLength::{Keyword, Units};
        let node = self.node;
        if matches!(property, P::Width | P::Height) {
            return self.size(property);
        }
        if let Some(calc) = node.calc.iter().find(|calc| calc.property == property) {
            let Basis::Length(basis) = self.basis(property)? else {
                return Some(Keyword(unset(property)));
            };
            let signed = is_inset(property) || is_margin(property);
            let length = f64::from(share(&calc.length, single(basis)).round());
            return Some(Units(whole(if signed { length } else { length.max(0.0) })));
        }
        let (sizes, bounds) = (node.content_sizes, node.percent_bounds);
        let bound = |content: Option<LayoutContentSize>, percent: Option<u32>, fixed| {
            if let Some(content) = content {
                return Some(Keyword(content_word(content)));
            }
            match percent {
                Some(points) => self.percent(property, i64::from(points)),
                None => Some(fixed_or(fixed, property)),
            }
        };
        let side = |length: u32| Some(Units(i64::from(length)));
        let margin =
            |auto, length: i32| Some(if auto { Keyword("auto") } else { Units(i64::from(length)) });
        match property {
            P::Width | P::Height => None,
            P::MinWidth => bound(sizes.min_width, bounds.min_width, node.min_width),
            P::MaxWidth => bound(sizes.max_width, bounds.max_width, node.max_width),
            P::MinHeight => bound(sizes.min_height, bounds.min_height, node.min_height),
            P::MaxHeight => bound(sizes.max_height, bounds.max_height, node.max_height),
            P::FlexBasis => match node.flex_basis {
                LayoutLength::Percent(points) => bound(sizes.flex_basis, Some(points), None),
                LayoutLength::Fixed(length) => bound(sizes.flex_basis, None, Some(length)),
                LayoutLength::Auto | LayoutLength::Flex { .. } => {
                    bound(sizes.flex_basis, None, None)
                }
            },
            P::MarginTop => margin(node.margin_auto.top, node.margin.top),
            P::MarginRight => margin(node.margin_auto.right, node.margin.right),
            P::MarginBottom => margin(node.margin_auto.bottom, node.margin.bottom),
            P::MarginLeft => margin(node.margin_auto.left, node.margin.left),
            P::PaddingTop => side(node.padding.top),
            P::PaddingRight => side(node.padding.right),
            P::PaddingBottom => side(node.padding.bottom),
            P::PaddingLeft => side(node.padding.left),
            P::Top => self.inset(property, node.inset.top),
            P::Right => self.inset(property, node.inset.right),
            P::Bottom => self.inset(property, node.inset.bottom),
            P::Left => self.inset(property, node.inset.left),
            P::RowGap => side(node.resolved_row_gap()),
            P::ColumnGap => side(node.resolved_column_gap()),
        }
    }

    /// The size `width` or `height` describes: the border box, or the content box when the
    /// node's lengths do.
    fn size(&self, property: LayoutCalcProperty) -> Option<LayoutUsedLength> {
        if self.hidden {
            return None;
        }
        let (rect, node) = (self.placement.rect, self.node);
        let (size, edges) = if property == LayoutCalcProperty::Width {
            let edges =
                [node.padding.left, node.padding.right, node.border.left, node.border.right];
            (rect.width, edges)
        } else {
            let edges =
                [node.padding.top, node.padding.bottom, node.border.top, node.border.bottom];
            (rect.height, edges)
        };
        let edges = if node.content_box { edges.into_iter().sum() } else { 0 };
        Some(LayoutUsedLength::Units(i64::from(size.saturating_sub(edges))))
    }

    fn inset(&self, property: LayoutCalcProperty, inset: LayoutInset) -> Option<LayoutUsedLength> {
        Some(match inset {
            LayoutInset::Unset | LayoutInset::Auto => LayoutUsedLength::Keyword("auto"),
            LayoutInset::Fixed(length) => LayoutUsedLength::Units(i64::from(length)),
            LayoutInset::Signed(length) => LayoutUsedLength::Units(i64::from(length)),
            LayoutInset::Percent(points) => return self.percent(property, i64::from(points)),
        })
    }

    fn percent(&self, property: LayoutCalcProperty, points: i64) -> Option<LayoutUsedLength> {
        Some(match self.basis(property)? {
            Basis::Length(basis) => {
                let share = f64::from(basis) * single_points(points) / 10_000.0;
                LayoutUsedLength::Units(whole(share.round()))
            }
            Basis::Content => LayoutUsedLength::Keyword(unset(property)),
        })
    }

    /// What a percentage of `property` is a share of; `None` without a box.
    fn basis(&self, property: LayoutCalcProperty) -> Option<Basis> {
        use LayoutCalcProperty as P;
        if self.hidden {
            return None;
        }
        let tree = || self.cache.tree.as_ref();
        let own = self.placement.content_rect;
        if property == P::ColumnGap {
            return Some(Basis::Length(own.width));
        }
        if property == P::RowGap {
            let definite = tree()?.has_definite_height(self.node.id).ok()?;
            return Some(Basis::Length(if definite { own.height } else { 0 }));
        }
        let vertical =
            matches!(property, P::Height | P::MinHeight | P::MaxHeight | P::Top | P::Bottom)
                || property == P::FlexBasis && !self.in_row();
        let Some(owner) = self.placement.owner_id.filter(|_| !self.node.is_viewport_rooted())
        else {
            let viewport = self.units().viewport(self.snapshot.request.viewport);
            return Some(Basis::Length(if vertical { viewport.rows } else { viewport.columns }));
        };
        let mut around = self.cache.placement(owner)?;
        if self.node.position == LayoutPosition::Absolute {
            // The padding box of the nearest positioned box, or of the outermost one.
            while let Some(next) = around.owner_id
                && self.cache.node(around.id, around.generation)?.position == LayoutPosition::Static
            {
                around = self.cache.placement(next)?;
            }
            let (content, padding) = (around.content_rect, around.padding);
            return Some(Basis::Length(if vertical {
                content.height + padding.top + padding.bottom
            } else {
                content.width + padding.left + padding.right
            }));
        }
        if !vertical {
            return Some(Basis::Length(around.content_rect.width));
        }
        let definite = tree()?.has_definite_height(around.id).ok()?;
        Some(if definite { Basis::Length(around.content_rect.height) } else { Basis::Content })
    }

    /// Whether the box is an item of a row.
    #[must_use]
    pub fn in_row(&self) -> bool {
        self.placement
            .owner_id
            .and_then(|owner| self.cache.placement(owner))
            .and_then(|owner| self.cache.node(owner.id, owner.generation))
            .is_some_and(|owner| owner.direction == super::model::LayoutAxis::Row)
    }
}

const fn is_inset(property: LayoutCalcProperty) -> bool {
    use LayoutCalcProperty as P;
    matches!(property, P::Top | P::Right | P::Bottom | P::Left)
}

const fn is_margin(property: LayoutCalcProperty) -> bool {
    use LayoutCalcProperty as P;
    matches!(property, P::MarginTop | P::MarginRight | P::MarginBottom | P::MarginLeft)
}

/// The word of a property without a length.
const fn unset(property: LayoutCalcProperty) -> &'static str {
    if matches!(property, LayoutCalcProperty::MaxWidth | LayoutCalcProperty::MaxHeight) {
        "none"
    } else {
        "auto"
    }
}

fn fixed_or(fixed: Option<u32>, property: LayoutCalcProperty) -> LayoutUsedLength {
    fixed.map_or(LayoutUsedLength::Keyword(unset(property)), |length| {
        LayoutUsedLength::Units(i64::from(length))
    })
}

const fn content_word(size: LayoutContentSize) -> &'static str {
    match size {
        LayoutContentSize::Min => "min-content",
        LayoutContentSize::Max => "max-content",
        LayoutContentSize::Fit => "fit-content",
    }
}

#[expect(clippy::cast_precision_loss, reason = "admitted lengths are far below 2^24")]
const fn single(length: u32) -> f32 {
    length as f32
}

#[expect(clippy::cast_precision_loss, reason = "admitted basis points are far below 2^53")]
const fn single_points(points: i64) -> f64 {
    points as f64
}

#[expect(clippy::cast_possible_truncation, reason = "a rounded length within the layout limits")]
const fn whole(length: f64) -> i64 {
    length as i64
}
