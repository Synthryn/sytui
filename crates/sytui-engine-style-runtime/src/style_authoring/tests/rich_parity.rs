use super::{Quota, decode_style_authoring, record, root_packet, text, theme_packet};
use crate::{StyleAuthoringContext, compile_style_authoring};
use sytui_protocol::{PropertyValue, StylePaintColor};

fn color(value: StylePaintColor) -> String {
    match value {
        StylePaintColor::TerminalDefault => "default".to_owned(),
        StylePaintColor::Ansi16(index) => format!("ansi16:{index}"),
        StylePaintColor::Ansi256(index) => format!("ansi256:{index}"),
        StylePaintColor::Rgba { red, green, blue, alpha } => {
            format!("#{red:02x}{green:02x}{blue:02x}{alpha:02x}")
        }
    }
}

fn canonical(property: &PropertyValue) -> String {
    match property {
        PropertyValue::Bool(value) => value.to_string(),
        PropertyValue::Integer(value) => value.to_string(),
        PropertyValue::Text(value) => value.as_str().to_owned(),
        PropertyValue::Gradient(Some(gradient)) => gradient
            .stops()
            .iter()
            .map(|stop| format!("{}:{}", stop.position(), color(stop.color())))
            .collect::<Vec<_>>()
            .join(","),
        PropertyValue::Shadow(Some(shadow)) => format!(
            "{},{},{},{},{}",
            shadow.offset_x(),
            shadow.offset_y(),
            shadow.blur_radius(),
            shadow.spread(),
            color(shadow.color())
        ),
        other => panic!("unexpected rich value {other:?}"),
    }
}

/// Authored rich-paint class lists shared with the JSX retention test.
///
/// Header rows list the compared retained keys and the values a missing key
/// stands for; each vector row is `classes<TAB>key=value...`.
const VECTORS: &str = include_str!("../../../../../spec/sytui/rich-paint-parity.tsv");

fn header<'a>(prefix: &str) -> Vec<&'a str> {
    VECTORS
        .lines()
        .find_map(|line| line.strip_prefix(prefix))
        .expect("parity header")
        .split('\t')
        .filter(|field| !field.is_empty())
        .collect()
}

#[test]
fn rich_class_lists_retain_the_shared_canonical_values() {
    let keys = header("#keys");
    let defaults = header("#defaults");
    let theme_bytes = theme_packet(vec![]);
    let theme = decode_style_authoring(&theme_bytes).expect("theme");
    let mut vectors = 0;
    for row in VECTORS.lines().filter(|line| !line.starts_with('#')) {
        let mut fields = row.split('\t');
        let classes = fields.next().expect("classes");
        let mut expected =
            fields.map(|field| field.split_once('=').expect("key=value")).collect::<Vec<_>>();
        expected.sort_unstable();
        let node_bytes = root_packet(1, &record(vec![("classUtilities", text(classes))]));
        let node = decode_style_authoring(&node_bytes).expect("node");
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let compiled =
            compile_style_authoring(&node, &theme, StyleAuthoringContext::default(), &mut quota)
                .expect("rich class list compiles");
        let mut observed = keys
            .iter()
            .filter_map(|key| {
                let value = canonical(compiled.styles().get(*key)?);
                let is_default = defaults
                    .iter()
                    .any(|default| default.split_once('=') == Some((key, value.as_str())));
                (!is_default).then(|| ((*key).to_owned(), value))
            })
            .collect::<Vec<_>>();
        observed.sort_unstable();
        let expected = expected
            .into_iter()
            .map(|(key, value)| (key.to_owned(), value.to_owned()))
            .collect::<Vec<_>>();
        assert_eq!(observed, expected, "{classes}");
        vectors += 1;
    }
    assert!(vectors >= 4, "the shared vector file lost rows");
}
