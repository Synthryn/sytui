use super::model::LayoutRect;
use super::overlay_placement::LayoutOverlayRule;

/// Geometry supplied for an explicit rectangle or a retained subtree projection.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LayoutOverlayGeometry {
    /// Independent authored geometry with optional owner clipping.
    Rectangle {
        /// Overlay rectangle in layout coordinates.
        rect: LayoutRect,
        /// Whether the rectangle is clipped to the owner's bounds.
        clip_to_owner: bool,
    },
    /// Final origin of a retained overlay root; descendant geometry remains native-owned.
    Retained {
        /// Identifier of the retained overlay root node.
        root_id: u64,
        /// Horizontal origin of the root.
        x: i32,
        /// Vertical origin of the root.
        y: i32,
    },
    /// Projection of a retained overlay root that every solve places by its rule.
    Placed {
        /// Identifier of the retained overlay root node.
        root_id: u64,
        /// Where the root goes.
        rule: LayoutOverlayRule,
    },
}

/// A bounded viewport-independent overlay placement.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LayoutOverlay {
    /// Stable overlay identity, distinct from all node identities.
    pub id: u64,
    /// Retained node providing paint and semantic identity.
    pub owner_id: u64,
    /// Authored rectangle or retained-root projection.
    pub geometry: LayoutOverlayGeometry,
    /// Paint ordering value supplied by the owner.
    pub z_index: i32,
}

impl LayoutOverlay {
    /// Construct an independent rectangle overlay, admitted during layout.
    #[must_use]
    pub const fn rectangle(
        id: u64,
        owner_id: u64,
        rect: LayoutRect,
        z_index: i32,
        clip_to_owner: bool,
    ) -> Self {
        Self {
            id,
            owner_id,
            geometry: LayoutOverlayGeometry::Rectangle { rect, clip_to_owner },
            z_index,
        }
    }

    /// Project a retained owner relative to its root's final viewport origin.
    #[must_use]
    pub const fn retained(
        id: u64,
        owner_id: u64,
        root_id: u64,
        x: i32,
        y: i32,
        z_index: i32,
    ) -> Self {
        Self { id, owner_id, geometry: LayoutOverlayGeometry::Retained { root_id, x, y }, z_index }
    }

    /// Project a retained owner with its root placed by `rule`. Every overlay of one root carries
    /// the same rule; one whose owner has no layout is left out of the solve.
    #[must_use]
    pub const fn placed(
        id: u64,
        owner_id: u64,
        root_id: u64,
        rule: LayoutOverlayRule,
        z_index: i32,
    ) -> Self {
        Self { id, owner_id, geometry: LayoutOverlayGeometry::Placed { root_id, rule }, z_index }
    }

    /// Return the retained root for native projection commands.
    #[must_use]
    pub const fn retained_root_id(&self) -> Option<u64> {
        match self.geometry {
            LayoutOverlayGeometry::Rectangle { .. } => None,
            LayoutOverlayGeometry::Retained { root_id, .. }
            | LayoutOverlayGeometry::Placed { root_id, .. } => Some(root_id),
        }
    }
}
