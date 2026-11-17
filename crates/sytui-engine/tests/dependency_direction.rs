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
    let value = field_slice(object, key)?;
    let end = string_end(value, 0)?;
    (end == value.len()).then_some(&value[1..end - 1])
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
        if byte != b'\\' {
            escaped = false;
        }
    }
    None
}

fn composite_end(value: &str, start: usize, opening: u8, closing: u8) -> Option<usize> {
    let mut depth = 0;
    let mut in_string = false;
    let mut escaped = false;
    for cursor in start..value.len() {
        let byte = value.as_bytes()[cursor];
        if in_string {
            if byte == b'"' && !escaped {
                in_string = false;
            }
            escaped = byte == b'\\' && !escaped;
            if byte != b'\\' {
                escaped = false;
            }
        } else if byte == b'"' {
            in_string = true;
        } else if byte == opening {
            depth += 1;
        } else if byte == closing {
            depth -= 1;
            if depth == 0 {
                return Some(cursor + 1);
            }
        }
    }
    None
}

fn dependency<'a>(package: &'a PackageMetadata, name: &str) -> Option<&'a DependencyMetadata> {
    package.dependencies.iter().find(|dependency| dependency.name == name)
}

#[test]
fn manifest_has_no_host_or_framework_dependencies() {
    let package = cargo_package("sytui-engine");
    assert!(package.is_some(), "cargo metadata did not describe sytui-engine");
    let package = package.unwrap_or_default();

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
    for forbidden in ["unicode-linebreak", "crossterm", "crossbeam"] {
        assert!(dependency(&package, forbidden).is_none(), "forbidden dependency {forbidden}");
    }
    // The only test-time dependency verifies the downloaded Unicode conformance corpus.
    let unexpected: Vec<&str> = package
        .dependencies
        .iter()
        .filter(|dependency| match dependency.kind.as_deref() {
            None => false,
            Some("dev") => dependency.name != "sha2",
            Some(_) => true,
        })
        .map(|dependency| dependency.name.as_str())
        .collect();
    assert!(unexpected.is_empty(), "unexpected non-normal dependencies: {unexpected:?}");
}

#[test]
fn manifest_keeps_features_opt_in() {
    let package = cargo_package("sytui-engine");
    assert!(package.is_some(), "cargo metadata did not describe sytui-engine");
    assert!(package.unwrap_or_default().default_feature_is_empty);
}

#[test]
fn layout_adapter_keeps_external_handles_and_types_private() {
    let source = include_str!("../../sytui-engine-layout/src/layout.rs");

    assert!(!source.contains("taffy"));
    assert!(!source.contains("HostHandle"));
    assert!(!source.contains("PropertyValue"));
}
