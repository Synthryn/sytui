//! Rust-owned theme tokens, variables, and computed-style inheritance.
//!
//! The theme boundary deliberately keeps references typed and late-bound. A
//! frontend can submit the same [`StyleValueSource`] regardless of its
//! authoring language; resolution, fallback, diagnostics, and dependency
//! tracking all happen here.

mod model;
mod scopes;

pub use model::{
    ComputedStyle, MAX_STYLE_THEME_BYTES_VALUE, MAX_STYLE_THEME_CHANGE_HISTORY,
    MAX_STYLE_THEME_NAMESPACE_BYTES, MAX_STYLE_THEME_NAMESPACES, MAX_STYLE_THEME_REFERENCE_DEPTH,
    MAX_STYLE_THEME_TOKEN_NAME_BYTES, MAX_STYLE_THEME_TOKENS, MAX_STYLE_THEME_VALUE_BYTES,
    STYLE_THEME_DEFAULT_NAMESPACE, StyleComputedStyle, StyleDeclarations, StyleDependencySet,
    StyleResolver, StyleTheme, StyleThemeChange, StyleThemeDiagnostic, StyleThemeDiagnosticCode,
    StyleThemeError, StyleThemeErrorKind, StyleThemeIdentity, StyleThemeResolver, StyleToken,
    StyleTokenNamespace, StyleTokenReference, StyleTokenValue, StyleValueOrigin,
    StyleValueProvenance, StyleValueResolution, StyleValueSource, StyleVariable,
    StyleVariableReference, ThemeToken, ThemeTokenReference, ThemeTokenValue, resolve_style,
    resolve_style_token,
};
pub use scopes::{
    MAX_THEME_CONSUMER_READS, MAX_THEME_RESOLUTION_DEPTH, MAX_THEME_SCOPE_DEPTH,
    MAX_THEME_SCOPE_VARIABLES, MAX_THEME_SCOPES, MAX_THEME_VARIABLE_NAME_BYTES,
    MAX_THEME_VARIABLE_VALUE_BYTES, ROOT_THEME_SCOPE, ThemeConsumer, ThemeInvalidation, ThemeRead,
    ThemeResolution, ThemeScopeDiagnostic, ThemeScopeDiagnosticCode, ThemeScopeError, ThemeScopeId,
    ThemeScopeUpdate, ThemeScopes,
};
