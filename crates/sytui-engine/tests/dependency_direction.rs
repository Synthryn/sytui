use std::path::Path;
use std::process::Command;

#[derive(Default)]
struct PackageMetadata {
    dependencies: Vec<DependencyMetadata>,
    default_feature_is_empty: bool,
}

struct DependencyMetadata {
    name: String,
    requirement: String,
    kind: Option<String>,
    uses_default_features: bool,
    has_cjk_feature: bool,
}

fn cargo_package(name: &str) -> Option<PackageMetadata> {
    let cargo = option_env!("CARGO").unwrap_or("cargo");
    let output = Command::new(cargo)
        .args([
            "metadata",
            "--no-deps",
            "--format-version",
            "1",
            "--locked",
            "--manifest-path",
            concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.toml"),
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let metadata = String::from_utf8(output.stdout).ok()?;
    for package in objects(field_slice(&metadata, "packages")?)? {
        if string_field(package, "name") != Some(name) {
            continue;
        }
        let dependency_objects = objects(field_slice(package, "dependencies")?)?;
        let dependencies = dependency_objects
            .iter()
            .map(|dependency| {
                Some(DependencyMetadata {
                    name: string_field(dependency, "name")?.to_owned(),
                    requirement: string_field(dependency, "req")?.to_owned(),
                    kind: match field_slice(dependency, "kind")? {
                        "null" => None,
                        _ => Some(string_field(dependency, "kind")?.to_owned()),
                    },
                    uses_default_features: bool_field(dependency, "uses_default_features")?,
                    has_cjk_feature: has_string_feature(dependency, "features", "cjk")?,
                })
            })
            .collect::<Option<Vec<_>>>()?;
        assert_eq!(dependencies.len(), dependency_objects.len());
        let default_features = field_slice(package, "features")?;
        let default_features = field_slice(default_features, "default")?;
        let default_feature_is_empty = objects(default_features)?.is_empty();
        return Some(PackageMetadata { dependencies, default_feature_is_empty });
    }
    None
}

fn field_slice<'a>(object: &'a str, key: &str) -> Option<&'a str> {
    if object.as_bytes().first() != Some(&b'{') {
        return None;
    }
    let mut cursor = 1;
    while object.as_bytes().get(cursor) != Some(&b'}') {
        cursor += usize::from(object.as_bytes().get(cursor) == Some(&b','));
        let key_end = string_end(object, cursor)?;
        let field = &object[cursor + 1..key_end - 1];
        cursor = key_end;
        if object.as_bytes().get(cursor) != Some(&b':') {
            return None;
        }
        cursor += 1;
        let end = value_end(object, cursor)?;
        if field == key {
            return Some(object[cursor..end].trim());
        }
        cursor = end;
    }
    None
}

fn string_field<'a>(object: &'a str, key: &str) -> Option<&'a str> {
    string_value(field_slice(object, key)?)
}

fn bool_field(object: &str, key: &str) -> Option<bool> {
    match field_slice(object, key)? {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    }
}

fn has_string_feature(object: &str, key: &str, wanted: &str) -> Option<bool> {
    Some(
        objects(field_slice(object, key)?)?
            .iter()
            .map(|feature| string_value(feature))
            .collect::<Option<Vec<_>>>()?
            .contains(&wanted),
    )
}

fn string_value(value: &str) -> Option<&str> {
    let end = string_end(value, 0)?;
    (end == value.len()).then_some(&value[1..end - 1])
}

fn objects(array: &str) -> Option<Vec<&str>> {
    if array.as_bytes().first() != Some(&b'[') {
        return None;
    }
    let mut values = Vec::new();
    let mut cursor = 1;
    while array.as_bytes().get(cursor) != Some(&b']') {
        cursor += usize::from(array.as_bytes().get(cursor) == Some(&b','));
        let end = value_end(array, cursor)?;
        values.push(array[cursor..end].trim());
        cursor = end;
    }
    Some(values)
}

fn value_end(value: &str, start: usize) -> Option<usize> {
    match value.as_bytes().get(start)? {
        b'"' => string_end(value, start),
        b'{' => composite_end(value, start, b'{', b'}'),
        b'[' => composite_end(value, start, b'[', b']'),
        _ => value[start..]
            .bytes()
            .position(|byte| matches!(byte, b',' | b'}' | b']'))
            .map_or(Some(value.len()), |offset| Some(start + offset)),
    }
}

fn string_end(value: &str, start: usize) -> Option<usize> {
    if value.as_bytes().get(start) != Some(&b'"') {
        return None;
    }
    let mut escaped = false;
    for cursor in start + 1..value.len() {
        let byte = value.as_bytes()[cursor];
        if byte == b'"' && !escaped {
            return Some(cursor + 1);
        }
        escaped = byte == b'\\' && !escaped;
    }
    None
}

fn composite_end(value: &str, start: usize, opening: u8, closing: u8) -> Option<usize> {
    let mut depth = 0;
    let mut cursor = start;
    loop {
        let byte = *value.as_bytes().get(cursor)?;
        if byte == b'"' {
            cursor = string_end(value, cursor)?;
            continue;
        }
        if byte == opening {
            depth += 1;
        } else if byte == closing {
            depth -= 1;
            if depth == 0 {
                return Some(cursor + 1);
            }
        }
        cursor += 1;
    }
}

fn dependency<'a>(package: &'a PackageMetadata, name: &str) -> Option<&'a DependencyMetadata> {
    package.dependencies.iter().find(|dependency| dependency.name == name)
}

const ENGINE_CRATES: [&str; 13] = [
    "sytui-engine",
    "sytui-engine-core",
    "sytui-engine-css",
    "sytui-engine-text",
    "sytui-engine-layout",
    "sytui-engine-markup",
    "sytui-engine-paint",
    "sytui-engine-graphics",
    "sytui-engine-style",
    "sytui-engine-style-runtime",
    "sytui-engine-inspection",
    "sytui-engine-frame",
    "sytui-engine-tree",
];

fn engine_package(name: &str) -> PackageMetadata {
    let package = cargo_package(name);
    assert!(package.is_some(), "cargo metadata did not describe {name}");
    package.unwrap_or_default()
}

#[test]
fn text_crate_pins_unicode_dependencies() {
    let package = engine_package("sytui-engine-text");
    for (name, requirement, feature) in
        [("unicode-segmentation", "^1.13.3", false), ("unicode-width", "^0.2.2", true)]
    {
        let actual = dependency(&package, name);
        assert_eq!(actual.map(|dependency| dependency.requirement.as_str()), Some(requirement));
        assert!(actual.is_some_and(|dependency| {
            dependency.kind.is_none()
                && !dependency.uses_default_features
                && dependency.has_cjk_feature == feature
        }));
    }
}

#[test]
fn manifests_have_no_host_or_framework_dependencies() {
    for name in ENGINE_CRATES {
        let package = engine_package(name);
        for forbidden in ["unicode-linebreak", "crossterm", "crossbeam"] {
            assert!(
                dependency(&package, forbidden).is_none(),
                "{name}: forbidden dependency {forbidden}"
            );
        }
        // Dev dependencies: the text crate verifies and property-tests the Unicode conformance
        // corpus; the CSS crate property-tests lowering; the facade's integration tests decode PNGs.
        // A crate also names itself, to turn on its own test-only features.
        let allowed: &[&str] = match name {
            "sytui-engine-text" => &["sha2", "proptest"],
            "sytui-engine-css" => &["proptest"],
            "sytui-engine" => &["png"],
            "sytui-engine-style" => &["sha2"],
            _ => &[],
        };
        let unexpected: Vec<&str> = package
            .dependencies
            .iter()
            .filter(|dependency| match dependency.kind.as_deref() {
                None => false,
                Some("dev") => {
                    dependency.name != name && !allowed.contains(&dependency.name.as_str())
                }
                Some(_) => true,
            })
            .map(|dependency| dependency.name.as_str())
            .collect();
        assert!(
            unexpected.is_empty(),
            "{name}: unexpected non-normal dependencies: {unexpected:?}"
        );
    }
}

#[test]
fn manifests_keep_features_opt_in() {
    for name in ENGINE_CRATES {
        assert!(engine_package(name).default_feature_is_empty, "{name}: default features");
    }
}

#[test]
fn only_the_layout_crate_owns_taffy() {
    for name in ENGINE_CRATES {
        let owns = dependency(&engine_package(name), "taffy").is_some();
        assert_eq!(owns, name == "sytui-engine-layout", "{name}: taffy ownership");
    }
}

#[test]
fn layout_adapter_keeps_external_handles_and_types_private() {
    let root = Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../sytui-engine-layout/src"));
    let mut pending = vec![root.to_path_buf()];
    let mut solver_names_taffy = false;
    while let Some(directory) = pending.pop() {
        for entry in std::fs::read_dir(directory).expect("layout sources") {
            let path = entry.expect("layout source entry").path();
            if path.is_dir() {
                pending.push(path);
                continue;
            }
            let source = std::fs::read_to_string(&path).expect("layout source");
            assert!(!source.contains("HostHandle"), "{}", path.display());
            assert!(!source.contains("PropertyValue"), "{}", path.display());
            if source.contains("taffy") {
                let relative = path.strip_prefix(root).expect("below the source root");
                assert!(
                    relative.starts_with("layout/solver")
                        || relative == Path::new("layout/solver.rs"),
                    "taffy outside the solver: {}",
                    path.display()
                );
                solver_names_taffy = true;
            }
        }
    }
    assert!(solver_names_taffy, "the scan missed the solver");
}
