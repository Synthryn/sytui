//! Wire records for the computed style values of one node.

#[cfg(feature = "napi")]
use napi_derive::napi;
use sytui_engine::ComputedValue;

/// One computed style property.
#[derive(Clone, Debug, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeComputedStyleProperty {
    /// CSS property name.
    pub property: String,
    /// Its value; absent where the engine does not know it on the node.
    pub value: Option<NativeComputedStyleValue>,
}

/// One computed style value: `kind` names the field that holds it.
#[derive(Clone, Debug, Default, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeComputedStyleValue {
    /// `color`, `length`, `number`, `keyword` or `list`.
    pub kind: String,
    /// `#rrggbb`, or `#rrggbbaa` when not opaque.
    pub color: Option<String>,
    /// A length in terminal cells along its axis.
    pub cells: Option<f64>,
    /// A length in CSS pixels.
    pub pixels: Option<f64>,
    /// A plain number.
    pub number: Option<f64>,
    /// A CSS keyword.
    pub keyword: Option<String>,
    /// The values of a list in order.
    pub items: Option<Vec<NativeComputedStyleValue>>,
}

impl From<(String, Option<ComputedValue>)> for NativeComputedStyleProperty {
    fn from((property, value): (String, Option<ComputedValue>)) -> Self {
        Self { property, value: value.map(Into::into) }
    }
}

impl From<ComputedValue> for NativeComputedStyleValue {
    fn from(value: ComputedValue) -> Self {
        let of = |kind: &str| Self { kind: kind.to_owned(), ..Self::default() };
        match value {
            ComputedValue::Color([red, green, blue, alpha]) => {
                let color = if alpha == u8::MAX {
                    format!("#{red:02x}{green:02x}{blue:02x}")
                } else {
                    format!("#{red:02x}{green:02x}{blue:02x}{alpha:02x}")
                };
                Self { color: Some(color), ..of("color") }
            }
            ComputedValue::Length(length) => {
                Self { cells: length.cells, pixels: Some(length.pixels), ..of("length") }
            }
            ComputedValue::Number(number) => Self { number: Some(number), ..of("number") },
            ComputedValue::Keyword(keyword) => Self { keyword: Some(keyword), ..of("keyword") },
            ComputedValue::List(items) => {
                Self { items: Some(items.into_iter().map(Into::into).collect()), ..of("list") }
            }
        }
    }
}
