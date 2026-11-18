use super::*;
use crate::{
    ContainerQueryContainer, ContainerQueryRuntime, LayoutAdapter, LayoutAxis, LayoutLength,
    LayoutNode, LayoutRequest,
};

fn identity(node_id: u64, generation: u64) -> ContainerIdentity {
    ContainerIdentity::new(node_id, generation)
}

fn layout(root_width: u32, inner_width: u32, viewport: LayoutViewport) -> crate::LayoutResult {
    let mut leaf = LayoutNode::new(3);
    leaf.width = LayoutLength::fixed(1);
    let mut inner = LayoutNode::new(2);
    inner.direction = LayoutAxis::Row;
    inner.width = LayoutLength::fixed(inner_width);
    inner.height = LayoutLength::fixed(1);
    inner.push_child(leaf);
    let mut root = LayoutNode::new(1);
    root.direction = LayoutAxis::Row;
    root.width = LayoutLength::fixed(root_width);
    root.height = LayoutLength::fixed(1);
    root.push_child(inner);
    LayoutAdapter::new()
        .solve(&LayoutRequest::new(viewport, root))
        .expect("responsive fixture should solve")
}

fn container_evaluation(
    program: &ResponsiveVariantProgram,
    root_width: u32,
    inner_width: u32,
    viewport: LayoutViewport,
) -> ContainerQueryEvaluation {
    let solved = layout(root_width, inner_width, viewport);
    ContainerQueryRuntime::new()
        .evaluate(
            &solved,
            &[
                ContainerQueryContainer::named(identity(1, 1), "shell"),
                ContainerQueryContainer::new(identity(2, 1)),
            ],
            program.container_queries(),
            1,
        )
        .expect("responsive container query should evaluate")
}

#[test]
fn ordered_viewport_ranges_and_conjunction_are_deterministic() {
    let consumer = identity(3, 1);
    let variants = [
        ResponsiveVariant::viewport(1, "narrow", ResponsiveRange::width(None, Some(79))),
        ResponsiveVariant::new(2, "wide")
            .with_viewport(ResponsiveRange::width(Some(80), None))
            .with_container(ContainerVariant::new(
                7,
                consumer,
                ContainerQueryTarget::nearest(),
                ResponsiveRange::width(Some(4), None),
            )),
        ResponsiveVariant::container(
            3,
            "named-shell",
            ContainerVariant::new(
                8,
                consumer,
                ContainerQueryTarget::named("shell"),
                ResponsiveRange::width(Some(10), None),
            ),
        ),
    ];
    let program = ResponsiveVariantProgram::compile(&variants).expect("valid variants");
    assert_eq!(program.variants().iter().map(|variant| variant.id).collect::<Vec<_>>(), [1, 2, 3]);
    assert_eq!(program.container_queries().len(), 2);
    let evaluation =
        container_evaluation(&program, 10, 5, LayoutViewport { columns: 100, rows: 24 });
    let wide = program.evaluate(
        ResponsiveVariantContext::new(LayoutViewport { columns: 100, rows: 24 }, 1)
            .with_container_evaluation(&evaluation),
    );
    assert_eq!(wide.active_variants(), &[2, 3]);
    let narrow = program.evaluate(
        ResponsiveVariantContext::new(LayoutViewport { columns: 79, rows: 24 }, 1)
            .with_container_evaluation(&evaluation),
    );
    assert_eq!(narrow.active_variants(), &[1, 3]);
}

#[test]
fn range_bounds_and_missing_or_stale_dimensions_fail_closed() {
    let consumer = identity(3, 1);
    let variant = ResponsiveVariant::container(
        1,
        "shell",
        ContainerVariant::new(
            7,
            consumer,
            ContainerQueryTarget::named("shell"),
            ResponsiveRange::width(Some(4), None),
        ),
    );
    let program = ResponsiveVariantProgram::compile(&[variant]).expect("valid variant");
    let missing = program
        .evaluate(ResponsiveVariantContext::new(LayoutViewport { columns: 80, rows: 24 }, 1));
    assert_eq!(missing.active_variants().len(), 0);
    let stale = container_evaluation(&program, 10, 8, LayoutViewport { columns: 80, rows: 24 });
    let stale = program.evaluate(
        ResponsiveVariantContext::new(LayoutViewport { columns: 80, rows: 24 }, 2)
            .with_container_evaluation(&stale),
    );
    assert_eq!(stale.active_variants().len(), 0);
    assert!(ResponsiveRange::width(Some(8), Some(4)).validate().is_err());
}

#[test]
fn resize_invalidates_only_dependent_variant() {
    let consumer = identity(3, 1);
    let program = ResponsiveVariantProgram::compile(&[
        ResponsiveVariant::container(
            1,
            "shell",
            ContainerVariant::new(
                7,
                consumer,
                ContainerQueryTarget::nearest(),
                ResponsiveRange::width(Some(4), None),
            ),
        ),
        ResponsiveVariant::viewport(2, "wide", ResponsiveRange::width(Some(80), None)),
    ])
    .expect("valid variants");
    let first_query =
        container_evaluation(&program, 10, 8, LayoutViewport { columns: 80, rows: 24 });
    let first = program.evaluate(
        ResponsiveVariantContext::new(LayoutViewport { columns: 80, rows: 24 }, 1)
            .with_container_evaluation(&first_query),
    );
    let resized_viewport_query =
        container_evaluation(&program, 10, 8, LayoutViewport { columns: 70, rows: 24 });
    let resized_viewport = program.evaluate(
        ResponsiveVariantContext::new(LayoutViewport { columns: 70, rows: 24 }, 1)
            .with_container_evaluation(&resized_viewport_query),
    );
    assert_eq!(resized_viewport.invalidated_variants(&first), [2].into_iter().collect());
    assert!(resized_viewport.invalidated_consumers(&first).is_empty());

    let resized_container_query =
        container_evaluation(&program, 10, 3, LayoutViewport { columns: 80, rows: 24 });
    let resized_container = program.evaluate(
        ResponsiveVariantContext::new(LayoutViewport { columns: 80, rows: 24 }, 1)
            .with_container_evaluation(&resized_container_query),
    );
    assert_eq!(resized_container.invalidated_variants(&first), [1].into_iter().collect());
    assert_eq!(resized_container.invalidated_consumers(&first), [consumer].into_iter().collect());
}
