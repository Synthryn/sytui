use std::collections::BTreeMap;

use crate::custom_paint::CustomPaintUsage;

use super::super::{
    geometry::PaintRect,
    types::{PaintError, PaintLimits},
    validation::{PaintTextBudget, admit_node, union_bounds},
};
use super::model::{PaintList, PaintNode};

impl PaintNode {
    /// Return checked effective output bounds after transforms and effects.
    ///
    /// A clip with no visible child output returns None. Transform nodes
    /// compose with descendant transforms; shadows include blur, spread, and
    /// offset in their result.
    ///
    /// # Errors
    ///
    /// Returns an error when geometry, resources, or effective bounds exceed
    /// the default paint limits.
    pub fn effective_bounds(&self) -> Result<Option<PaintRect>, PaintError> {
        let limits = PaintLimits::default();
        let mut node_count = 0;
        let mut clip_count = 0;
        let mut resources = BTreeMap::new();
        let mut text_budget = PaintTextBudget::default();
        let mut custom_usage = CustomPaintUsage::default();
        let mut custom_registrations = BTreeMap::new();
        let mut custom_authorities = BTreeMap::new();
        admit_node(
            self,
            &limits,
            1,
            &mut node_count,
            &mut clip_count,
            &mut resources,
            &mut text_budget,
            &mut custom_usage,
            &mut custom_registrations,
            &mut custom_authorities,
        )
    }

    /// Validate this node and descendants against default limits.
    ///
    /// # Errors
    ///
    /// Returns an error when this node, geometry, or descendants are invalid.
    pub fn validate(&self) -> Result<(), PaintError> {
        self.effective_bounds().map(|_| ())
    }
}

impl PaintList {
    /// Admit one node at the end of the list.
    ///
    /// Validation occurs before mutation, so rejection leaves order unchanged.
    ///
    /// # Errors
    ///
    /// Returns an error when the node or resulting list exceeds a bound.
    pub fn push(&mut self, node: PaintNode) -> Result<usize, PaintError> {
        self.admit_metadata(&node)?;
        let index = self.nodes.len();
        self.nodes.push(node);
        Ok(index)
    }

    /// Admit one node; a rejection leaves the list unchanged.
    pub(super) fn admit_metadata(&mut self, node: &PaintNode) -> Result<(), PaintError> {
        let node_count = self.node_count;
        let clip_count = self.clip_count;
        let text_budget = self.text_budget.clone();
        let custom_usage = self.custom_usage;
        let custom_registrations = self.custom_registrations.clone();
        let custom_authorities = self.custom_authorities.clone();
        let admitted = self.admit_metadata_in_place(node);
        if admitted.is_err() {
            self.node_count = node_count;
            self.clip_count = clip_count;
            self.text_budget = text_budget;
            self.custom_usage = custom_usage;
            self.custom_registrations = custom_registrations;
            self.custom_authorities = custom_authorities;
        }
        admitted
    }

    /// Admit one node without a rollback copy; the caller drops the list on error.
    pub(super) fn admit_metadata_in_place(&mut self, node: &PaintNode) -> Result<(), PaintError> {
        let mut resources = BTreeMap::new();
        let output = admit_node(
            node,
            &self.limits,
            1,
            &mut self.node_count,
            &mut self.clip_count,
            &mut resources,
            &mut self.text_budget,
            &mut self.custom_usage,
            &mut self.custom_registrations,
            &mut self.custom_authorities,
        )?;
        for (identity, generation) in &resources {
            if let Some(active) = self.resources.get(identity) {
                if active != generation {
                    return Err(PaintError::resource("resource generation is stale"));
                }
            }
        }
        self.effective_bounds =
            union_bounds(self.effective_bounds, output, self.limits.max_dimension, "paint list")?;
        self.resources.extend(resources);
        Ok(())
    }

    /// Validate every node and list budget without mutation.
    ///
    /// # Errors
    ///
    /// Returns an error when a node, geometry, or list budget is invalid.
    pub fn validate(&self) -> Result<(), PaintError> {
        self.limits.validate()?;
        let mut node_count = 0;
        let mut clip_count = 0;
        let mut resources = BTreeMap::new();
        let mut text_budget = PaintTextBudget::default();
        let mut custom_usage = CustomPaintUsage::default();
        let mut custom_registrations = BTreeMap::new();
        let mut custom_authorities = BTreeMap::new();
        let mut effective_bounds = None;
        for node in &self.nodes {
            let output = admit_node(
                node,
                &self.limits,
                1,
                &mut node_count,
                &mut clip_count,
                &mut resources,
                &mut text_budget,
                &mut custom_usage,
                &mut custom_registrations,
                &mut custom_authorities,
            )?;
            effective_bounds =
                union_bounds(effective_bounds, output, self.limits.max_dimension, "paint list")?;
        }
        if node_count != self.node_count
            || clip_count != self.clip_count
            || resources != self.resources
            || text_budget != self.text_budget
            || custom_usage != self.custom_usage
            || custom_registrations != self.custom_registrations
            || custom_authorities != self.custom_authorities
            || effective_bounds != self.effective_bounds
        {
            return Err(PaintError::invalid("paint list admission metadata is inconsistent"));
        }
        Ok(())
    }
}
