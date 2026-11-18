use super::*;

fn catalog() -> &'static crate::StyleCatalog {
    crate::canonical_style_catalog().expect("canonical catalog")
}

fn sample() -> ResolvedStyleInspection {
    let catalog = catalog();
    let compilation =
        crate::compile_style_source(catalog, "bg-red-500 p-2 w-4").expect("style source");
    let program = crate::compile_style_program_with_inspection(
        catalog,
        &crate::StyleTheme::tailwind_palette(),
        &compilation,
    )
    .expect("program");
    crate::inspect_style_program(catalog, &program).expect("inspection")
}

#[test]
fn empty_projection_owns_no_heap() {
    let inspection = ResolvedStyleInspection {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        catalog_revision: CURRENT_STYLE_INSPECTION_REVISION,
        registry_revision: CURRENT_STYLE_INSPECTION_REVISION,
        properties: Vec::new(),
        diagnostics: Vec::new(),
        truncated: false,
    };
    assert_eq!(inspection.checked_heap_bytes(), Some(0));
}

#[test]
fn spare_capacity_counts_actual_allocation_not_length() {
    let mut inspection = sample();
    let property_size = core::mem::size_of::<StylePropertyInspection>();
    let diagnostic_size = core::mem::size_of::<StyleInspectionDiagnostic>();
    inspection.properties.shrink_to_fit();
    inspection.diagnostics.shrink_to_fit();
    let names = inspection.properties.iter().map(|item| item.name.capacity()).sum::<usize>();
    let expected = |inspection: &ResolvedStyleInspection| {
        inspection.properties.capacity() * property_size
            + inspection.diagnostics.capacity() * diagnostic_size
            + names
    };
    assert_eq!(inspection.checked_heap_bytes(), Some(expected(&inspection)));
    let length = inspection.properties.len();
    inspection.properties.reserve_exact(7);
    inspection.diagnostics.reserve_exact(5);
    assert!(inspection.properties.capacity() >= length + 7);
    assert_eq!(inspection.properties.len(), length);
    assert_eq!(inspection.checked_heap_bytes(), Some(expected(&inspection)));
}

#[test]
fn owned_names_with_excess_string_capacity_are_counted() {
    let mut inspection = sample();
    assert_ne!(inspection.properties.len(), 0);
    let before = inspection.checked_heap_bytes().expect("before");
    let name = &mut inspection.properties[0].name;
    let old = name.capacity();
    name.reserve_exact(64);
    let extra = name.capacity() - old;
    assert!(extra >= 64);
    assert_eq!(inspection.checked_heap_bytes(), Some(before + extra));
}

#[test]
fn overflow_is_refused_by_the_shared_helpers_without_allocating() {
    assert_eq!(storage::vec_bytes::<StylePropertyInspection>(usize::MAX), None);
    assert_eq!(storage::vec_bytes::<StylePropertyInspection>(0), Some(0));
    assert_eq!(storage::add(usize::MAX, 1), None);
    assert_eq!(storage::add(3, 4), Some(7));
}
