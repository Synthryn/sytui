use super::{
    AuthoringError, AuthoringResult, StyleAuthoringContext,
    colors::Colors,
    conditions::Conditions,
    emit,
    layer::{Layer, enumeration},
    node::Node,
    recipe,
    theme::Theme,
    utility, utility_emit,
};
use crate::rich_style_budget::RichStyleScope;
use crate::{StyleCascadeInput, StyleCascadeLayer, StyleCatalog};
use sytui_protocol::StyleAuthoring;

pub(super) fn assemble(
    node_source: &StyleAuthoring<'_>,
    theme_source: &StyleAuthoring<'_>,
    catalog: &StyleCatalog,
    context: StyleAuthoringContext<'_>,
    budget: &mut RichStyleScope<'_, '_>,
) -> AuthoringResult<(StyleCascadeInput, bool)> {
    let checkpoint = budget.checkpoint();
    let result = assemble_inner(node_source, theme_source, catalog, context, budget);
    let Some(retained) =
        result.as_ref().ok().map_or(Some(0), |(input, _)| input.owned_storage_bytes())
    else {
        drop(result);
        budget.settle_since(checkpoint, 0)?;
        return Err(AuthoringError::invalid("assembled declaration storage"));
    };
    budget.settle_since(checkpoint, retained)?;
    result
}

fn assemble_inner(
    node_source: &StyleAuthoring<'_>,
    theme_source: &StyleAuthoring<'_>,
    catalog: &StyleCatalog,
    context: StyleAuthoringContext<'_>,
    budget: &mut RichStyleScope<'_, '_>,
) -> AuthoringResult<(StyleCascadeInput, bool)> {
    let mut node = Node::read(node_source)?;
    let theme = Theme::read(theme_source)?;
    let conditions = Conditions::read(node.conditions.take(), budget)?;
    let mut colors = Colors::new(&theme, context.light, context.native.rich_color_depth());
    let mut input = StyleCascadeInput::new();
    let mut component = Layer::new(catalog, StyleCascadeLayer::ComponentRecipe);
    recipe::apply(
        node.recipe,
        &theme,
        context.native,
        &conditions,
        &mut component,
        &mut colors,
        budget,
    )?;
    if let Some(patch) = node.component.take() {
        emit::apply(patch, &mut component, &mut colors, budget)?;
    }
    component.append_to(&mut input, budget)?;
    let prepared = utility::prepare(&node, &theme, catalog, context.native, budget)?;
    let mut classes = Layer::new(catalog, StyleCascadeLayer::Class);
    let grow = utility_emit::apply(prepared, catalog, &mut colors, &mut classes, budget)?;
    classes.append_to(&mut input, budget)?;
    let mut inline = Layer::new(catalog, StyleCascadeLayer::Inline);
    if let Some(patch) = node.inline.take() {
        emit::apply(patch, &mut inline, &mut colors, budget)?;
    }
    inline.append_to(&mut input, budget)?;
    if context.ascii {
        let mut policy = Layer::new(catalog, StyleCascadeLayer::User);
        policy.set("glyph-profile", enumeration("ascii", budget)?, budget)?;
        policy.append_to(&mut input, budget)?;
    }
    Ok((input, grow))
}
