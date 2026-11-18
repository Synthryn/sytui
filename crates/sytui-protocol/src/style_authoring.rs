//! Bounded original authoring data, before native style semantic admission.
mod generated;
mod owned;
mod reader;
mod validation;

use core::fmt;

pub use owned::OwnedStyleAuthoring;
use reader::Reader;

type Result<T, E = StyleAuthoringError> = core::result::Result<T, E>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum StyleAuthoringErrorKind {
    Magic,
    Revision,
    Digest,
    Truncated,
    Limit,
    Tag,
    Utf8,
    Value,
    RootField,
    Order,
    Trailing,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub struct StyleAuthoringError {
    pub kind: StyleAuthoringErrorKind,
    pub offset: usize,
}
impl StyleAuthoringError {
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

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StyleAuthoringKind {
    Node,
    Theme,
}
#[derive(Clone, Debug)]
pub enum StyleAuthoringValue<'a> {
    Boolean(bool),
    Number(f64),
    Text(&'a str),
    List(StyleAuthoringList<'a>),
    Record(StyleAuthoringRecord<'a>),
}
#[derive(Clone, Debug)]
pub struct StyleAuthoringEntry<'a> {
    pub key: &'a str,
    pub value: StyleAuthoringValue<'a>,
}

macro_rules! source_list {
    ($name:ident, $item:ident, $read:ident) => {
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

#[derive(Clone, Debug)]
pub struct StyleAuthoring<'a> {
    kind: StyleAuthoringKind,
    root: StyleAuthoringRecord<'a>,
    values: usize,
}
impl<'a> StyleAuthoring<'a> {
    #[must_use]
    pub const fn kind(&self) -> StyleAuthoringKind {
        self.kind
    }
    #[must_use]
    pub fn root(&self) -> StyleAuthoringRecord<'a> {
        self.root.clone()
    }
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
