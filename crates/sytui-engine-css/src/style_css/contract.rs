//! Binary decoding of compiled program records (record version 4). Lowering owns CSS semantics.
use std::fmt;

/// Largest accepted program packet, in bytes.
pub const MAX_PACKET_BYTES: usize = 262_144;
/// Longest accepted text field, in bytes.
pub const MAX_TEXT_BYTES: usize = 8192;
/// Most declarations one program record may carry.
pub const MAX_DECLARATIONS: usize = 256;
/// Most custom-property defaults one program record may carry.
pub const MAX_DEFAULTS: usize = 256;
/// Most nodes allowed in one condition tree.
pub const MAX_CONDITION_NODES: usize = 128;
/// Deepest nesting allowed in a condition tree.
pub const MAX_CONDITION_DEPTH: usize = 16;
/// Most children allowed under one condition node.
pub const MAX_CHILDREN: usize = 32;

/// Reason a program record failed to decode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum ContractError {
    /// A count or size exceeded its documented limit.
    Limit,
    /// A field held a value outside its allowed set.
    Value,
    /// The record revision is not supported.
    Revision,
    /// The packet ended before the record was complete.
    Truncated,
    /// Bytes remained after the record was fully decoded.
    Trailing,
}
impl ContractError {
    /// Returns the stable diagnostic code for this error.
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::Limit => "tailwind_record.limit",
            Self::Value => "tailwind_record.value",
            Self::Revision => "tailwind_record.revision",
            Self::Truncated => "tailwind_record.truncated",
            Self::Trailing => "tailwind_record.trailing",
        }
    }
}
impl fmt::Display for ContractError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}
impl std::error::Error for ContractError {}
type Result<T, E = ContractError> = std::result::Result<T, E>;

/// One CSS declaration with its cascade ordering keys.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Declaration<'a> {
    /// CSS property name.
    pub property: &'a str,
    /// CSS value text.
    pub value: &'a str,
    /// Whether the declaration carries `!important`.
    pub important: bool,
    /// Cascade layer the declaration came from.
    pub css_layer: &'a str,
    /// Selector specificity as three components.
    pub specificity: [u32; 3],
    /// Source order used to break specificity ties.
    pub rule_order: u32,
}
/// Boolean tree over node state that gates a program.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Condition<'a> {
    /// True when every child condition is true.
    And(Vec<Self>),
    /// True when any child condition is true.
    Or(Vec<Self>),
    /// True when the child condition is false.
    Not(Box<Self>),
    /// True when the named node state is active.
    State(&'a str),
    /// Attribute test against the node.
    Attr {
        /// Attribute namespace.
        namespace: &'a str,
        /// Attribute name.
        name: &'a str,
        /// Comparison operator.
        op: &'a str,
        /// Value compared against.
        value: &'a str,
    },
    /// Test of a related node, such as a named ancestor, against an inner condition.
    Relation {
        /// Relation kind.
        relation: &'a str,
        /// Relation name.
        name: &'a str,
        /// Condition the related node must satisfy.
        inner: Box<Self>,
    },
    /// Terminal media feature test.
    Media {
        /// Media feature name.
        feature: &'a str,
        /// Feature value compared against.
        value: u32,
    },
    /// Container width test in columns.
    Container {
        /// Container name.
        name: &'a str,
        /// Smallest matching width in columns.
        min_columns: u32,
        /// Largest matching width in columns.
        max_columns: u32,
    },
    /// Feature support query.
    Supports {
        /// Query text.
        query: &'a str,
    },
}
/// A custom property default applied when no declaration sets the property.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CustomPropertyDefault<'a> {
    /// Custom property name.
    pub name: &'a str,
    /// Default value text.
    pub value: &'a str,
    /// Whether the property inherits.
    pub inherits: bool,
}
/// Where a program came from in the authored stylesheet.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Source<'a> {
    /// Compiler that produced the program.
    pub compiler: &'a str,
    /// Stylesheet the rule belongs to.
    pub stylesheet: &'a str,
    /// Selector text of the originating rule.
    pub selector: &'a str,
}
/// Which node a program's declarations style, relative to the node it is attached to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Subject {
    /// The attached node itself.
    Own,
    /// Each child of the attached node that satisfies the record's filter.
    Child,
    /// Each descendant of the attached node that satisfies the record's filter.
    Descendant,
}
/// One compiled program: declarations plus the conditions under which they apply.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProgramRecord<'a> {
    /// Identifier unique within a registration batch.
    pub program_id: u32,
    /// Origin label of the program.
    pub origin: &'a str,
    /// Candidate class name that produced the program.
    pub candidate: &'a str,
    /// Declarations applied when the conditions hold.
    pub declarations: Vec<Declaration<'a>>,
    /// Evaluated at the attached node.
    pub conditions: Condition<'a>,
    /// Which nodes the declarations style.
    pub subject: Subject,
    /// Evaluated at each targeted node; always empty (true) for [`Subject::Own`].
    pub filter: Condition<'a>,
    /// Defaults for custom properties the declarations read.
    pub custom_property_defaults: Vec<CustomPropertyDefault<'a>>,
    /// Provenance of the program.
    pub source: Source<'a>,
}
/// The named states of a condition; the only other states are the `nth` forms.
const STATES: [&str; 21] = [
    "hover",
    "focus",
    "focus-visible",
    "focus-within",
    "active",
    "disabled",
    "selected",
    "checked",
    "expanded",
    "visited",
    "required",
    "invalid",
    "valid",
    "optional",
    "user-invalid",
    "user-valid",
    "empty",
    "first",
    "last",
    "odd",
    "even",
];

/// `nth(A,B)` or `nth-last(A,B)`, with `A` and `B` of at most six digits each.
fn is_nth(text: &str) -> bool {
    let number = |text: &str| {
        let digits = text.strip_prefix('-').unwrap_or(text);
        (1..=6).contains(&digits.len()) && digits.bytes().all(|byte| byte.is_ascii_digit())
    };
    text.strip_prefix("nth(")
        .or_else(|| text.strip_prefix("nth-last("))
        .and_then(|rest| rest.strip_suffix(')'))
        .and_then(|rest| rest.split_once(','))
        .is_some_and(|(step, offset)| number(step) && number(offset))
}

struct Reader<'a> {
    bytes: &'a [u8],
    offset: usize,
    nodes: usize,
}
impl<'a> Reader<'a> {
    fn take(&mut self, count: usize) -> Result<&'a [u8]> {
        let end = self.offset.checked_add(count).ok_or(ContractError::Limit)?;
        let result = self.bytes.get(self.offset..end).ok_or(ContractError::Truncated)?;
        self.offset = end;
        Ok(result)
    }
    fn byte(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }
    fn u32(&mut self) -> Result<u32> {
        let b = self.take(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }
    fn count(&mut self, max: usize) -> Result<usize> {
        let count = usize::try_from(self.u32()?).map_err(|_| ContractError::Limit)?;
        if count > max {
            return Err(ContractError::Limit);
        }
        Ok(count)
    }
    fn text(&mut self) -> Result<&'a str> {
        let count = self.count(MAX_TEXT_BYTES)?;
        let text = std::str::from_utf8(self.take(count)?).map_err(|_| ContractError::Value)?;
        if text.contains('\0') {
            return Err(ContractError::Value);
        }
        Ok(text)
    }
    fn choice(&mut self, choices: &[&str]) -> Result<&'a str> {
        let text = self.text()?;
        if !choices.contains(&text) {
            return Err(ContractError::Value);
        }
        Ok(text)
    }
    fn state(&mut self) -> Result<&'a str> {
        let text = self.text()?;
        if !STATES.contains(&text) && !is_nth(text) {
            return Err(ContractError::Value);
        }
        Ok(text)
    }
    fn boolean(&mut self) -> Result<bool> {
        match self.byte()? {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(ContractError::Value),
        }
    }
    fn condition(&mut self, depth: usize) -> Result<Condition<'a>> {
        self.nodes += 1;
        if depth > MAX_CONDITION_DEPTH || self.nodes > MAX_CONDITION_NODES {
            return Err(ContractError::Limit);
        }
        Ok(match self.byte()? {
            kind @ (0 | 1) => {
                let count = self.count(MAX_CHILDREN)?;
                let mut children = Vec::with_capacity(count);
                for _ in 0..count {
                    children.push(self.condition(depth + 1)?);
                }
                if kind == 0 { Condition::And(children) } else { Condition::Or(children) }
            }
            2 => Condition::Not(Box::new(self.condition(depth + 1)?)),
            3 => Condition::State(self.state()?),
            4 => Condition::Attr {
                namespace: self.choice(&["aria", "data", "html"])?,
                name: self.text()?,
                op: self.choice(&[
                    "present",
                    "equal",
                    "includes",
                    "prefix",
                    "suffix",
                    "substring",
                ])?,
                value: self.text()?,
            },
            5 => Condition::Relation {
                relation: self.choice(&["group", "peer", "ancestor", "child", "descendant"])?,
                name: self.text()?,
                inner: Box::new(self.condition(depth + 1)?),
            },
            6 => Condition::Media {
                feature: self.choice(&[
                    "min-columns",
                    "max-columns",
                    "grid",
                    "prefers-reduced-motion",
                    "dark",
                    "hover",
                    "pointer-fine",
                    "pointer-coarse",
                    "pointer-none",
                    "orientation-portrait",
                    "forced-colors",
                    "prefers-contrast-more",
                    "prefers-contrast-less",
                    "print",
                ])?,
                value: self.u32()?,
            },
            7 => {
                let name = self.text()?;
                let min_columns = self.u32()?;
                let max_columns = self.u32()?;
                if min_columns > max_columns {
                    return Err(ContractError::Value);
                }
                Condition::Container { name, min_columns, max_columns }
            }
            8 => Condition::Supports { query: self.text()? },
            _ => return Err(ContractError::Value),
        })
    }
}
/// Decode before native admission; borrows strings and bounds every allocation.
///
/// # Errors
/// Returns a stable contract code for incompatible, malformed or over-limit packets.
pub fn decode_program_record(bytes: &[u8]) -> Result<ProgramRecord<'_>> {
    if bytes.len() > MAX_PACKET_BYTES {
        return Err(ContractError::Limit);
    }
    let mut r = Reader { bytes, offset: 0, nodes: 0 };
    if r.take(8)? != b"SYTP\0\0\x04\0" {
        return Err(ContractError::Revision);
    }
    let program_id = r.u32()?;
    if program_id == 0 {
        return Err(ContractError::Value);
    }
    let origin = r.choice(&["class", "inline"])?;
    let candidate = r.text()?;
    let count = r.count(MAX_DECLARATIONS)?;
    let mut declarations = Vec::with_capacity(count);
    for _ in 0..count {
        let property = r.text()?;
        let value = r.text()?;
        let important = r.boolean()?;
        let css_layer = r.text()?;
        let specificity = [r.u32()?, r.u32()?, r.u32()?];
        if specificity.iter().any(|v| *v > 65535) {
            return Err(ContractError::Value);
        }
        declarations.push(Declaration {
            property,
            value,
            important,
            css_layer,
            specificity,
            rule_order: r.u32()?,
        });
    }
    let conditions = r.condition(1)?;
    let subject = match r.choice(&["self", "child", "descendant"])? {
        "child" => Subject::Child,
        "descendant" => Subject::Descendant,
        _ => Subject::Own,
    };
    r.nodes = 0;
    let filter = r.condition(1)?;
    if subject == Subject::Own && filter != Condition::And(Vec::new()) {
        return Err(ContractError::Value);
    }
    let count = r.count(MAX_DEFAULTS)?;
    let mut custom_property_defaults: Vec<CustomPropertyDefault<'_>> = Vec::with_capacity(count);
    for _ in 0..count {
        let name = r.text()?;
        if !name.starts_with("--") || custom_property_defaults.iter().any(|d| d.name == name) {
            return Err(ContractError::Value);
        }
        custom_property_defaults.push(CustomPropertyDefault {
            name,
            value: r.text()?,
            inherits: r.boolean()?,
        });
    }
    let source = Source {
        compiler: r.choice(&["tailwindcss@4.3.5"])?,
        stylesheet: r.text()?,
        selector: r.text()?,
    };
    if r.offset != bytes.len() {
        return Err(ContractError::Trailing);
    }
    Ok(ProgramRecord {
        program_id,
        origin,
        candidate,
        declarations,
        conditions,
        subject,
        filter,
        custom_property_defaults,
        source,
    })
}
