//! Lowers the declarations of one candidate set: cascade order, custom properties and the
//! direction that logical sides resolve in.

use std::collections::BTreeMap;

use super::{
    contract::{Declaration, ProgramRecord},
    mirror::mirrored,
    props::{DISCRETE_DROPPED, lower_property},
    tokens::{Tok, Vars, fold_case, tokenize},
    value::{
        Diagnostic, Fail, LoweredDeclaration, LoweredSet, LoweredValue, Reason, ThemeVariables,
    },
};

const CSS_WIDE: [&str; 5] = ["inherit", "initial", "unset", "revert", "revert-layer"];

/// CSS cascade order of one declaration, ascending priority (`!important` inverts layers).
fn cascade_key(
    program: usize,
    index: usize,
    declaration: &Declaration<'_>,
    origin: &str,
) -> impl Ord + use<> {
    let layered = !declaration.css_layer.is_empty();
    let layer_rank = if declaration.important { layered } else { !layered };
    (
        declaration.important,
        origin == "inline",
        layer_rank,
        declaration.specificity,
        declaration.rule_order,
        program,
        index,
    )
}

/// Custom properties declared by the cascade winners of one candidate set (`--*` declarations).
///
/// These are the values a node publishes to its descendants; the declaration-site text is kept
/// raw and resolved against the consuming node's environment.
#[must_use]
pub fn declared_custom_properties(programs: &[&ProgramRecord<'_>]) -> BTreeMap<String, String> {
    let mut declared: Vec<_> = programs
        .iter()
        .enumerate()
        .flat_map(|(p, program)| {
            program
                .declarations
                .iter()
                .enumerate()
                .filter(|(_, d)| d.property.starts_with("--"))
                .map(move |(i, d)| (cascade_key(p, i, d, program.origin), d))
        })
        .collect();
    declared.sort_by(|a, b| a.0.cmp(&b.0));
    declared
        .into_iter()
        .map(|(_, declaration)| (declaration.property.to_owned(), declaration.value.to_owned()))
        .collect()
}

/// Custom-property environment of one candidate set: defaults, overridden by the cascade winner
/// of every `--*` declaration across all programs of the set.
fn environment(programs: &[&ProgramRecord<'_>]) -> BTreeMap<String, String> {
    let mut raw = BTreeMap::new();
    for program in programs {
        for default in &program.custom_property_defaults {
            raw.insert(default.name.to_owned(), default.value.to_owned());
        }
    }
    raw.extend(declared_custom_properties(programs));
    raw
}

fn lower_one(
    vars: &mut Vars<'_>,
    declaration: &Declaration<'_>,
    rtl: bool,
) -> Result<super::props::Fields, Fail> {
    // An image needs the graphics protocol; the tokenizer has no unquoted `url(...)` form.
    if declaration.property.eq_ignore_ascii_case("background-image")
        && declaration.value.to_ascii_lowercase().contains("url(")
    {
        return Err(Fail {
            reason: Reason::RouteLimited,
            detail: "background-image: url() needs the graphics protocol".to_owned(),
        });
    }
    let property = declaration.property.to_ascii_lowercase();
    let mut tokens = vars.substitute(tokenize(declaration.value)?)?;
    fold_case(&mut tokens, &property);
    if let [Tok::Ident(word)] = tokens.as_slice()
        && CSS_WIDE.contains(&word.as_str())
    {
        // Text takes its parent's colour unless a declaration says otherwise, so this asks for
        // what declaring nothing gives.
        if property == "color" && word == "inherit" {
            return Ok(super::props::Fields::default());
        }
        return Err(Fail {
            reason: Reason::UnsupportedValue,
            detail: format!("CSS-wide keyword `{word}` has no terminal cascade meaning"),
        });
    }
    let property = if rtl { mirrored(property, &mut tokens) } else { property };
    lower_property(&property, &tokens)
}

/// Whether the winning `direction` declaration of the set says `rtl`; `None` without one.
fn declared_rtl(programs: &[&ProgramRecord<'_>], vars: &mut Vars<'_>) -> Option<bool> {
    let (_, winner) = programs
        .iter()
        .enumerate()
        .flat_map(|(p, program)| {
            program
                .declarations
                .iter()
                .enumerate()
                .filter(|(_, d)| d.property.eq_ignore_ascii_case("direction"))
                .map(move |(i, d)| (cascade_key(p, i, d, program.origin), d))
        })
        .max_by(|a, b| a.0.cmp(&b.0))?;
    match lower_one(vars, winner, false).ok()?.first() {
        Some((_, LoweredValue::Keyword(word))) => Some(*word == "rtl"),
        _ => None,
    }
}

/// Lower every non-custom declaration of one candidate set.
///
/// `programs` are the rule branches of one candidate whose conditions already passed (the
/// caller evaluates conditions). `--tw-*` and theme variables resolve against one shared
/// environment, so intermediate variables written by one branch are seen by all of them.
/// `external` supplies late-bound values (inherited custom properties, then theme scope),
/// overriding `customPropertyDefaults` but never a variable declared by the set itself.
/// `rtl` is the direction the node has when the set declares none: logical sides are resolved to
/// physical ones with it.
///
/// Every declaration either appears in [`LoweredSet::declarations`] (shorthands expand to
/// several entries) or yields exactly one [`Diagnostic`]. Two do both (route-limited): a `filter`
/// whose colour functions lower but which also names `blur()`/`drop-shadow()`, and a `transition`
/// shorthand that says `allow-discrete`.
#[must_use]
pub fn lower_programs(
    programs: &[&ProgramRecord<'_>],
    external: Option<ThemeVariables<'_>>,
    rtl: bool,
) -> LoweredSet {
    let mut env = environment(programs);
    if let Some(lookup) = external {
        let declared: Vec<&str> = programs
            .iter()
            .flat_map(|program| program.declarations.iter())
            .filter(|d| d.property.starts_with("--"))
            .map(|d| d.property)
            .collect();
        for (name, value) in &mut env {
            if !declared.contains(&name.as_str())
                && let Some(late) = lookup(name)
            {
                *value = late;
            }
        }
    }
    let mut vars = Vars::new(env, external);
    let rtl = declared_rtl(programs, &mut vars).unwrap_or(rtl);
    let mut set = LoweredSet::default();
    for program in programs {
        let mut order = 0_u32;
        for declaration in &program.declarations {
            if declaration.property.starts_with("--") {
                continue;
            }
            match lower_one(&mut vars, declaration, rtl) {
                Ok(fields) => {
                    for (key, value) in fields {
                        if key == "transition-behavior" {
                            set.diagnostics.push(Diagnostic::new(
                                program.program_id,
                                key,
                                "allow-discrete",
                                Reason::RouteLimited,
                                DISCRETE_DROPPED.to_owned(),
                            ));
                            continue;
                        }
                        if let LoweredValue::Filter(list) = &value
                            && !list.limited.is_empty()
                        {
                            set.diagnostics.push(Diagnostic::new(
                                    program.program_id,
                                    declaration.property,
                                    declaration.value,
                                    Reason::RouteLimited,
                                    format!(
                                        "filter {}() has no cell form; the colour functions are applied",
                                        list.limited.join("() and ")
                                    ),
                                ));
                        }
                        set.declarations.push(LoweredDeclaration {
                            program_id: program.program_id,
                            inline: program.origin == "inline",
                            key,
                            value,
                            important: declaration.important,
                            css_layer: declaration.css_layer.to_owned(),
                            specificity: declaration.specificity,
                            rule_order: declaration.rule_order,
                            order,
                        });
                        order = order.saturating_add(1);
                    }
                }
                Err(fail) => set.diagnostics.push(Diagnostic::new(
                    program.program_id,
                    declaration.property,
                    declaration.value,
                    fail.reason,
                    fail.detail,
                )),
            }
        }
    }
    set
}
