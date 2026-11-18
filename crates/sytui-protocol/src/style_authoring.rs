//! Bounded original authoring data, before native style semantic admission.
mod generated;
mod owned;
mod reader;
mod validation;

use core::fmt;

pub use owned::OwnedStyleAuthoring;
use reader::Reader;

type Result<T, E = StyleAuthoringError> = core::result::Result<T, E>;

/// Why a style-authoring packet was rejected.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum StyleAuthoringErrorKind {
    /// The magic bytes are wrong.
    Magic,
    /// The revision is unsupported.
    Revision,
    /// The digest does not match.
    Digest,
    /// The packet ends early.
    Truncated,
    /// A limit was exceeded.
    Limit,
    /// A value tag is unknown.
    Tag,
    /// Text is not UTF-8.
    Utf8,
    /// A value is invalid.
    Value,
    /// A root field is missing or unknown.
    RootField,
    /// Keys are not in canonical order.
    Order,
    /// Bytes follow the packet.
    Trailing,
}
/// A rejected style-authoring packet.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub struct StyleAuthoringError {
    /// The reason.
    pub kind: StyleAuthoringErrorKind,
    /// Byte offset of the failure.
    pub offset: usize,
}
impl StyleAuthoringError {
    /// A stable machine-readable code.
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self.kind {
            StyleAuthoringErrorKind::Magic => "style_authoring.magic",
            StyleAuthoringErrorKind::Revision => "style_authoring.revision",
            StyleAuthoringErrorKind::Digest => "style_authoring.digest",
            StyleAuthoringErrorKind::Truncated => "style_authoring.truncated",
            StyleAuthoringErrorKind::Limit => "style_authoring.limit",
            StyleAuthoringErrorKind::Tag => "style_authoring.tag",
            StyleAuthoringErrorKind::Utf8 => "style_authoring.utf8",
            StyleAuthoringErrorKind::Value => "style_authoring.value",
            StyleAuthoringErrorKind::RootField => "style_authoring.root_field",
            StyleAuthoringErrorKind::Order => "style_authoring.order",
            StyleAuthoringErrorKind::Trailing => "style_authoring.trailing",
        }
    }
}
impl fmt::Display for StyleAuthoringError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} at packet byte {}", self.code(), self.offset)
    }
}
impl core::error::Error for StyleAuthoringError {}

/// Whether the packet styles a node or a theme.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StyleAuthoringKind {
    /// A node style.
    Node,
    /// A theme scope style.
    Theme,
}
/// One decoded style-authoring value.
#[derive(Clone, Debug)]
pub enum StyleAuthoringValue<'a> {
    /// A true or false value.
    Boolean(bool),
    /// A floating-point value.
    Number(f64),
    /// A UTF-8 string value.
    Text(&'a str),
    /// An ordered list of values.
    List(StyleAuthoringList<'a>),
    /// A set of named values.
    Record(StyleAuthoringRecord<'a>),
}
/// One key and value of a record.
#[derive(Clone, Debug)]
pub struct StyleAuthoringEntry<'a> {
    /// Name of the entry within its record.
    pub key: &'a str,
    /// The value.
    pub value: StyleAuthoringValue<'a>,
}

macro_rules! source_list {
    ($name:ident, $item:ident, $read:ident) => {
        /// Lazy decoder over the items of a style-authoring list or record.
        #[derive(Clone, Debug)]
        pub struct $name<'a> {
            reader: Reader<'a>,
            remaining: usize,
        }
        impl<'a> Iterator for $name<'a> {
            type Item = Result<$item<'a>>;
            fn next(&mut self) -> Option<Self::Item> {
                if self.remaining == 0 {
                    return None;
                }
                self.remaining -= 1;
                let result = self.reader.$read();
                if result.is_err() {
                    self.remaining = 0;
                }
                Some(result)
            }
            fn size_hint(&self) -> (usize, Option<usize>) {
                (self.remaining, Some(self.remaining))
            }
        }
        impl ExactSizeIterator for $name<'_> {}
        impl core::iter::FusedIterator for $name<'_> {}
    };
}
source_list!(StyleAuthoringList, StyleAuthoringValue, value);
source_list!(StyleAuthoringRecord, StyleAuthoringEntry, entry);

/// A validated style-authoring packet, borrowed from its bytes.
#[derive(Clone, Debug)]
pub struct StyleAuthoring<'a> {
    kind: StyleAuthoringKind,
    root: StyleAuthoringRecord<'a>,
    values: usize,
}
impl<'a> StyleAuthoring<'a> {
    /// Whether the packet styles a node or a theme.
    #[must_use]
    pub const fn kind(&self) -> StyleAuthoringKind {
        self.kind
    }
    /// The root record.
    #[must_use]
    pub fn root(&self) -> StyleAuthoringRecord<'a> {
        self.root.clone()
    }
    /// The number of values in the packet.
    #[must_use]
    pub const fn value_count(&self) -> usize {
        self.values
    }
}

/// Validate the whole data envelope and its closed root shape before borrowing it.
/// Nested property, predicate and theme semantics require separate native admission.
///
/// # Errors
/// Refuses incompatible, malformed or over-limit data without copying its contents.
pub fn decode_style_authoring(packet: &[u8]) -> Result<StyleAuthoring<'_>> {
    use StyleAuthoringErrorKind as Kind;
    use generated::{DIGEST, LIMIT_PACKET_BYTES, MAGIC, MAJOR, MINOR, ROOT_NODE, ROOT_THEME};
    let mut reader = Reader::new(packet);
    if packet.len() > LIMIT_PACKET_BYTES {
        return Err(reader.error(Kind::Limit));
    }
    if reader.take(4)? != MAGIC {
        return Err(reader.error(Kind::Magic));
    }
    if reader.u16()? != MAJOR || reader.u16()? != MINOR {
        return Err(reader.error(Kind::Revision));
    }
    if reader.take(32)? != DIGEST {
        return Err(reader.error(Kind::Digest));
    }
    let kind = match reader.byte()? {
        ROOT_NODE => StyleAuthoringKind::Node,
        ROOT_THEME => StyleAuthoringKind::Theme,
        _ => return Err(reader.error(Kind::Tag)),
    };
    let value = reader.value()?;
    reader.finish()?;
    let StyleAuthoringValue::Record(root) = value else {
        return Err(reader.error(Kind::RootField));
    };
    let values = validation::root(kind, root.clone())?;
    Ok(StyleAuthoring { kind, root, values })
}
