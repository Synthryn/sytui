use super::{
    AuthoringError, AuthoringResult,
    node::Node,
    ordering,
    theme::Theme,
    utility_source,
    variant_order::{self, Rank},
};
use crate::rich_style_budget::{RichStyleScope, reserve_rich_vector};
use crate::style_value_compiler::compile_single_admitted;
use crate::{RichStyleBudget, StyleCacheContext, StyleCatalog, StyleValueCompilation};

pub(super) struct Prepared {
    pub(super) source: String,
    pub(super) compilation: StyleValueCompilation,
    pub(super) active: bool,
    group: u8,
    order: usize,
    family: u32,
    variants: [Rank; 16],
    variant_count: usize,
}

pub(super) fn prepare(
    node: &Node<'_>,
    theme: &Theme<'_>,
    catalog: &StyleCatalog,
    context: StyleCacheContext,
    budget: &mut RichStyleScope<'_, '_>,
) -> AuthoringResult<Vec<Prepared>> {
    let checkpoint = budget.checkpoint();
    let result = prepare_inner(node, theme, catalog, context, budget);
    let Some(retained) = result.as_ref().ok().map_or(Some(0), owned_bytes) else {
        drop(result);
        budget.settle_since(checkpoint, 0)?;
        return Err(crate::EngineError::invalid_input("prepared utility storage overflowed").into());
    };
    budget.settle_since(checkpoint, retained)?;
    result
}

fn prepare_inner(
    node: &Node<'_>,
    theme: &Theme<'_>,
    catalog: &StyleCatalog,
    context: StyleCacheContext,
    budget: &mut RichStyleScope<'_, '_>,
) -> AuthoringResult<Vec<Prepared>> {
    let leaves = utility_source::expand(node, theme, budget)?;
    let mut prepared = Vec::new();
    let mut backing = 0;
    for leaf in leaves {
        let compilation = compile_single_admitted(catalog, &leaf.source, budget)?;
        let declaration = compilation
            .declarations()
            .first()
            .ok_or(AuthoringError::Unsupported("empty utility compilation"))?;
        let provenance = declaration.provenance();
        let body = leaf
            .source
            .get(provenance.body().as_range())
            .ok_or(AuthoringError::invalid("compiled utility body"))?;
        let family = ordering::family_key(body);
        let mut variants = [Rank::default(); 16];
        let count = provenance.prefixes().len();
        if count > variants.len() {
            return Err(AuthoringError::invalid("utility prefix count"));
        }
        let mut active = true;
        for (slot, span) in variants.iter_mut().zip(provenance.prefixes()) {
            let raw = leaf
                .source
                .get(span.as_range())
                .ok_or(AuthoringError::invalid("compiled utility prefix"))?;
            let decoded = if raw.contains('\\') {
                budget.reserve(raw.len())?;
                Some(crate::style_utility::unescape(raw))
            } else {
                None
            };
            let name = decoded.as_deref().unwrap_or(raw);
            let activation = crate::style_cache::activate_prefix(catalog, name, context)
                .ok_or(AuthoringError::Unsupported("utility prefix"));
            *slot = variant_order::rank(name);
            let decoded_bytes = decoded.as_ref().map_or(0, String::capacity);
            drop(decoded);
            budget.release_after_drop(decoded_bytes)?;
            active &= activation?;
        }
        reserve_rich_vector(&mut prepared, 1, &mut backing, budget)?;
        prepared.push(Prepared {
            source: leaf.source,
            compilation,
            active,
            group: leaf.group,
            order: leaf.order,
            family,
            variants,
            variant_count: if ordering::ignores_variant_order(family) { 0 } else { count },
        });
    }
    prepared.sort_unstable_by(|left, right| {
        left.group
            .cmp(&right.group)
            .then_with(|| left.family.cmp(&right.family))
            .then_with(|| {
                left.variants[..left.variant_count].cmp(&right.variants[..right.variant_count])
            })
            .then_with(|| left.order.cmp(&right.order))
    });
    Ok(prepared)
}

pub(super) fn owned_bytes(values: &Vec<Prepared>) -> Option<usize> {
    values.iter().try_fold(
        values.capacity().checked_mul(core::mem::size_of::<Prepared>())?,
        |bytes, value| {
            bytes
                .checked_add(value.source.capacity())?
                .checked_add(value.compilation.owned_storage_bytes()?)
        },
    )
}
