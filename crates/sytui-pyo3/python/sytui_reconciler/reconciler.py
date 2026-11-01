"""Minimal keyed tree reconciliation for the PyO3 session adapter.

Python owns component functions, state, and callback registration. Rust owns
layout, style resolution, input routing, and cell/frame semantics.
"""

from dataclasses import dataclass, field
from functools import wraps
from types import MappingProxyType
from typing import Any, Callable, Dict, Mapping, Optional, Sequence, Tuple

from .paint_wire import encode_gradient, encode_shadow
from .semantic import is_semantic_role
from .style_schema import (
    STYLE_GLYPH_KEYS as _PUBLIC_STYLE_GLYPH_KEYS,
    STYLE_GLYPH_SCHEMA as _PUBLIC_STYLE_GLYPH_SCHEMA,
    STYLE_INTERACTION_KEYS as _PUBLIC_STYLE_INTERACTION_KEYS,
    STYLE_INTERACTION_SCHEMA as _PUBLIC_STYLE_INTERACTION_SCHEMA,
    STYLE_LAYOUT_KEYS as _PUBLIC_STYLE_LAYOUT_KEYS,
    STYLE_LAYOUT_SCHEMA as _PUBLIC_STYLE_LAYOUT_SCHEMA,
    STYLE_PAINT_KEYS as _PUBLIC_STYLE_PAINT_KEYS,
    STYLE_PAINT_SCHEMA as _PUBLIC_STYLE_PAINT_SCHEMA,
    STYLE_ROOT_KEYS as _PUBLIC_STYLE_ROOT_KEYS,
)
from .wire import (
    NATIVE_WIRE_LIMITS,
    NATIVE_WIRE_MUTATION_MAGIC,
    NATIVE_WIRE_MUTATION_TAGS,
    NATIVE_WIRE_PROTOCOL_REVISION,
)

MAX_U64 = (1 << 64) - 1
MAX_TEXT_BYTES = NATIVE_WIRE_LIMITS["maxTextBytes"]
MAX_RECORDS = NATIVE_WIRE_LIMITS["maxRecords"]
MIN_I64 = -(1 << 63)
MAX_I64 = (1 << 63) - 1

_RESERVED_PROP_NAMES = frozenset(
    {
        "bindings",
        "children",
        "className",
        "documentGeneration",
        "documentLineEnd",
        "documentLineStart",
        "documentRevision",
        "documentTotalLines",
        "documentViewport",
        "id",
        "responsive",
        "semantics",
        "selection",
        "style",
        "viewport",
    }
)
class ReconcilerError(ValueError):
    """Raised when a Python tree cannot cross the native semantic boundary."""


@dataclass(frozen=True)
class Handle:
    session: int
    node: int
    generation: int


@dataclass(frozen=True)
class Element:
    kind: str
    props: Mapping[str, Any] = field(default_factory=dict)
    children: Tuple["Element", ...] = ()
    key: Optional[str] = None
    component: Optional[Callable[..., "Element"]] = field(default=None, compare=False, repr=False)

    def __post_init__(self) -> None:
        if not isinstance(self.kind, str) or not self.kind:
            raise ReconcilerError("element kind must be non-empty text")
        if self.kind == "text" and self.children:
            raise ReconcilerError("text elements cannot contain children")
        if not isinstance(self.props, Mapping):
            raise ReconcilerError("element props must be a mapping")
        object.__setattr__(self, "props", _freeze(self.props))
        object.__setattr__(self, "children", tuple(self.children))
        if self.key is not None and not isinstance(self.key, str):
            object.__setattr__(self, "key", str(self.key))


Node = Element


def view(*children: Element, key: Optional[str] = None, **props: Any) -> Element:
    return Element("view", props, tuple(children), key)


def text(value: str, key: Optional[str] = None, **props: Any) -> Element:
    if not isinstance(value, str):
        value = str(value)
    return Element("text", {"text": value, **props}, (), key)


def input(value: str, key: Optional[str] = None, **props: Any) -> Element:
    if not isinstance(value, str):
        value = str(value)
    return Element("input", {"value": value, **props}, (), key)


def component(render: Callable[[Mapping[str, Any]], Element]) -> Callable[..., Element]:
    """Mark a Python function as a component while retaining its identity."""

    if not callable(render):
        raise TypeError("component render must be callable")

    @wraps(render)
    def invoke(props: Optional[Mapping[str, Any]] = None, *, key: Optional[str] = None) -> Element:
        result = render({} if props is None else props)
        if not isinstance(result, Element):
            raise ReconcilerError("component must return an Element")
        return Element(result.kind, result.props, result.children, result.key if key is None else key, invoke)

    return invoke


class State:
    """Small explicit state cell; callers reconcile after changing its value."""

    def __init__(self, value: Any) -> None:
        self._value = value

    @property
    def value(self) -> Any:
        return self._value

    def set(self, value: Any) -> Any:
        self._value = value
        return value

    def update(self, update: Callable[[Any], Any]) -> Any:
        return self.set(update(self._value))


@dataclass(frozen=True)
class Reconciliation:
    root: Element
    batch: bytes
    operations: Tuple[Mapping[str, Any], ...]
    handles: Mapping[str, Handle]
    receipt: Optional[Any] = None


@dataclass
class _Record:
    identity: str
    element: Element
    handle: Handle
    parent: Optional[str]
    children: Tuple[str, ...]
    text: Optional[str]
    class_name: Optional[str]
    properties: Mapping[str, Mapping[str, Any]]
    styles: Mapping[str, Mapping[str, Any]]
    custom_paint: Optional[Mapping[str, Any]]
    custom_paint_fingerprint: Any
    callback_token: Optional[int]


@dataclass(frozen=True)
class _PreparedCallback:
    handle: Any
    owns_handle: bool
    staged: bool


class Reconciler:
    """Retain keyed identities and submit coarse protocol batches to Rust."""

    def __init__(self, session: Optional[Any] = None, session_id: Optional[int] = None) -> None:
        self._session = session
        self._session_id = session_id if session_id is not None else (session.session_id() if session is not None else 1)
        _positive_u64(self._session_id, "session id")
        self._records: Dict[str, _Record] = {}
        self._next_node = 1
        self._next_generation = 1
        self._next_transaction = 1
        self._next_callback = 1
        self._callbacks: Dict[str, Callable[[Any], Any]] = {}
        self._callback_tokens: Dict[str, int] = {}
        self._callback_handles: Dict[str, Any] = {}
        self._callback_functions: Dict[str, Callable[[Any], Any]] = {}
        self._callback_targets: Dict[str, Tuple[int, int, int]] = {}
        self._pending_records = 0
        self._pending_text_bytes = 0

    def bind_callback(self, identity: str, callback: Callable[[Any], Any]) -> None:
        if not isinstance(identity, str) or not identity:
            raise ReconcilerError("callback identity must be non-empty text")
        if not callable(callback):
            raise TypeError("callback must be callable")
        self._callbacks[identity] = callback

    def unbind_callback(self, identity: str) -> bool:
        # Callback finalizers may re-enter, so publish every map before releasing one.
        retired_callbacks = (self._callbacks.get(identity), self._callback_functions.get(identity))
        self._callbacks.pop(identity, None)
        self._callback_tokens.pop(identity, None)
        self._callback_functions.pop(identity, None)
        self._callback_targets.pop(identity, None)
        handle = self._callback_handles.pop(identity, None)
        if handle is not None:
            _cancel_callback_handle(handle)
        del retired_callbacks
        return handle is not None

    def render(self, render: Callable[[Mapping[str, Any]], Element], props: Optional[Mapping[str, Any]] = None) -> Reconciliation:
        return self.reconcile(render({} if props is None else props))

    def reconcile(self, root: Element) -> Reconciliation:
        if not isinstance(root, Element):
            raise ReconcilerError("reconciliation requires an Element root")
        allocation = (
            self._next_node,
            self._next_generation,
            self._next_transaction,
            self._next_callback,
        )
        self._pending_records = 0
        self._pending_text_bytes = 0
        next_records: Dict[str, _Record] = {}
        prepared_callbacks: Dict[str, _PreparedCallback] = {}
        receipt = None
        try:
            self._visit(root, "root", None, next_records)
            operations = []
            removed = set(self._records).difference(next_records)
            for identity, previous in self._records.items():
                if identity in removed and not _removed_ancestor(previous, removed, self._records):
                    operations.append({"kind": "delete", "handle": previous.handle})
            for identity, previous in self._records.items():
                next_record = next_records.get(identity)
                if (
                    next_record is not None
                    and next_record.handle != previous.handle
                    and not _replaced_ancestor(previous, next_records, self._records)
                ):
                    operations.append({"kind": "delete", "handle": previous.handle})
            for identity, record in next_records.items():
                previous = self._records.get(identity)
                if previous is None or previous.handle != record.handle:
                    operations.extend(_create_operations(record, next_records))
                    continue
                operations.extend(_update_operations(previous, record))
            for identity, record in next_records.items():
                previous = self._records.get(identity)
                if previous is None or previous.handle != record.handle:
                    current_children = ()
                else:
                    current_children = tuple(
                        self._records[child].handle
                        for child in previous.children
                        if child in next_records
                        and self._records[child].handle == next_records[child].handle
                    )
                operations.extend(_order_operations(record, next_records, current_children))
            operations.append({"kind": "commit", "transaction": self._next_transaction})
            encoded = _encode_batch(operations)
            # Stage callbacks before native admission; failures leave both
            # the scene and the committed Python state untouched.
            prepared_callbacks = self._prepare_callback_state(next_records)
            if self._session is not None:
                receipt = self._session.submit(encoded)
        except Exception:
            _rollback_callback_state(prepared_callbacks)
            self._next_node, self._next_generation, self._next_transaction, self._next_callback = allocation
            self._pending_records = 0
            self._pending_text_bytes = 0
            raise
        self._pending_records = 0
        self._pending_text_bytes = 0
        self._records = next_records
        self._next_transaction += 1
        self._commit_callback_state(next_records, prepared_callbacks)
        return Reconciliation(
            root,
            encoded,
            tuple(operations),
            MappingProxyType({key: value.handle for key, value in next_records.items()}),
            receipt,
        )

    def close(self) -> None:
        for identity in tuple(self._callback_handles):
            self.unbind_callback(identity)
        if self._session is not None:
            close = getattr(self._session, "close", None)
            if callable(close):
                close()

    def _visit(self, element: Element, identity: str, parent: Optional[str], records: Dict[str, _Record]) -> None:
        previous = self._records.get(identity)
        component = element.component
        survives = previous is not None and previous.element.kind == element.kind and previous.element.component == component
        handle = previous.handle if survives else self._new_handle(previous)
        element_text = _element_text(element)
        class_name = element.props.get("className")
        if class_name is not None and not isinstance(class_name, str):
            raise ReconcilerError("className must be text")
        custom_paint = element.props.get("customPaint")
        if custom_paint is not None and not isinstance(custom_paint, Mapping):
            raise ReconcilerError("customPaint must be a mapping")
        custom_paint = None if custom_paint is None else _freeze(custom_paint)
        properties = _property_map(element)
        styles = _style_map(element.props.get("style"))
        self._pending_records += 1
        if self._pending_records > MAX_RECORDS:
            raise ReconcilerError("reconciliation record limit exceeded")
        self._pending_text_bytes += len(element_text.encode("utf-8")) if element_text is not None else 0
        self._pending_text_bytes += len(class_name.encode("utf-8")) if class_name is not None else 0
        self._pending_text_bytes += _property_map_text_bytes(properties)
        self._pending_text_bytes += _property_map_text_bytes(styles)
        if custom_paint is not None:
            self._pending_text_bytes += _custom_paint_text_bytes(custom_paint)
        if self._pending_text_bytes > MAX_TEXT_BYTES:
            raise ReconcilerError("mutation text exceeds its aggregate byte limit")
        record = _Record(
            identity,
            element,
            handle,
            parent,
            (),
            element_text,
            class_name,
            properties,
            styles,
            custom_paint,
            _fingerprint(custom_paint),
            self._callback_token(identity, previous, handle),
        )
        records[identity] = record
        children = []
        keys = set()
        for index, child in enumerate(element.children):
            if not isinstance(child, Element):
                raise ReconcilerError("children must be Elements")
            if child.key is not None:
                if child.key in keys:
                    raise ReconcilerError("duplicate sibling key: %s" % child.key)
                keys.add(child.key)
            child_identity = _child_identity(identity, child, index)
            if child_identity in records:
                raise ReconcilerError("ambiguous sibling identity: %s" % child_identity)
            children.append(child_identity)
            self._visit(child, child_identity, identity, records)
        record.children = tuple(children)

    def _new_handle(self, previous: Optional[_Record]) -> Handle:
        generation = self._next_generation
        if previous is not None:
            generation = max(generation, previous.handle.generation + 1)
        handle = Handle(self._session_id, self._next_node, generation)
        _positive_u64(handle.node, "node id")
        _positive_u64(handle.generation, "node generation")
        self._next_node += 1
        self._next_generation = generation + 1
        return handle

    def _callback_token(self, identity: str, previous: Optional[_Record], handle: Handle) -> Optional[int]:
        callback = self._callbacks.get(identity)
        if callback is None:
            return None
        token = self._callback_tokens.get(identity)
        # Replacements need a fresh token so the old registration can stay
        # live until the native scene has admitted this transaction.
        if (
            token is None
            or previous is None
            or previous.callback_token != token
            or self._callback_functions.get(identity) is not callback
            or self._callback_targets.get(identity) != _target(handle)
        ):
            token = self._next_callback
            self._next_callback += 1
        return token

    def _desired_callback_state(
        self, records: Mapping[str, _Record]
    ) -> Dict[str, Tuple[int, Callable[[Any], Any], Tuple[int, int, int]]]:
        return {
            identity: (record.callback_token, self._callbacks[identity], _target(record.handle))
            for identity, record in records.items()
            if record.callback_token is not None and identity in self._callbacks
        }

    def _prepare_callback_state(self, records: Mapping[str, _Record]) -> Dict[str, _PreparedCallback]:
        desired = self._desired_callback_state(records)
        registry = getattr(self._session, "callbacks", None) if self._session is not None else None
        register = getattr(registry, "register_with_token", None) if registry is not None else None
        stage = getattr(registry, "stage_replacement", None) if registry is not None else None
        prepared: Dict[str, _PreparedCallback] = {}
        try:
            for identity, (token, callback, target) in desired.items():
                old_handle = self._callback_handles.get(identity)
                needs_registration = (
                    old_handle is None
                    or self._callback_tokens.get(identity) != token
                    or self._callback_functions.get(identity) is not callback
                    or self._callback_targets.get(identity) != target
                )
                if not needs_registration or registry is None:
                    prepared[identity] = _PreparedCallback(old_handle, False, False)
                    continue
                old_token = self._callback_tokens.get(identity)
                if old_handle is not None and old_token is not None and callable(stage):
                    handle = stage(old_token, token, callback, target)
                    prepared[identity] = _PreparedCallback(handle, True, True)
                    continue
                if not callable(register):
                    raise ReconcilerError("callback registry does not support token registration")
                handle = register(token, callback, target)
                prepared[identity] = _PreparedCallback(handle, True, False)
        except Exception:
            _rollback_callback_state(prepared)
            raise
        return prepared

    def _commit_callback_state(
        self, records: Mapping[str, _Record], prepared: Mapping[str, _PreparedCallback]
    ) -> None:
        desired = self._desired_callback_state(records)
        # Keep retired callables alive until all callback maps reflect this commit.
        retired_callbacks = []
        retired_handles = []
        active = set(self._callback_tokens) | set(self._callback_handles) | set(self._callback_functions) | set(self._callback_targets)
        for identity in active.difference(desired):
            handle = self._callback_handles.pop(identity, None)
            if handle is not None:
                retired_handles.append(handle)
            self._callback_tokens.pop(identity, None)
            callback = self._callback_functions.pop(identity, None)
            if callback is not None:
                retired_callbacks.append(callback)
            self._callback_targets.pop(identity, None)
        for identity, (token, callback, target) in desired.items():
            old_handle = self._callback_handles.get(identity)
            state = prepared[identity]
            handle = state.handle
            if state.staged:
                commit = getattr(handle, "commit", None)
                if not callable(commit):
                    raise ReconcilerError("callback reservation does not support commit")
                handle = commit()
            if old_handle is not None and old_handle is not handle:
                retired_handles.append(old_handle)
            old_callback = self._callback_functions.get(identity)
            if old_callback is not None and old_callback is not callback:
                retired_callbacks.append(old_callback)
            if handle is None:
                self._callback_handles.pop(identity, None)
            else:
                self._callback_handles[identity] = handle
            self._callback_tokens[identity] = token
            self._callback_functions[identity] = callback
            self._callback_targets[identity] = target
        for handle in retired_handles:
            _cancel_callback_handle(handle)
        del retired_callbacks


IncrementalComponentReconciler = Reconciler


def create_component_reconciler(session: Optional[Any] = None, session_id: Optional[int] = None) -> Reconciler:
    return Reconciler(session, session_id)


def _rollback_callback_state(prepared: Mapping[str, _PreparedCallback]) -> None:
    for state in prepared.values():
        if state.owns_handle:
            _cancel_callback_handle(state.handle)


def _child_identity(parent: str, child: Element, index: int) -> str:
    return "%s/%s" % (parent, "index:%d" % index if child.key is None else "key:%s" % child.key.replace("%", "%25").replace("/", "%2F"))


def _element_text(element: Element) -> Optional[str]:
    if element.kind not in ("text", "input"):
        return None
    value = element.props.get("text", element.props.get("value", ""))
    if not isinstance(value, str):
        raise ReconcilerError("text and input values must be text")
    if len(value.encode("utf-8")) > MAX_TEXT_BYTES:
        raise ReconcilerError("text exceeds its byte limit")
    return value


def _property_map(element: Element) -> Dict[str, Mapping[str, Any]]:
    properties: Dict[str, Mapping[str, Any]] = {}
    for name, value in element.props.items():
        if name in _RESERVED_PROP_NAMES:
            continue
        if element.kind in ("text", "input") and name == "text":
            continue
        if element.kind == "custom-paint" and name in ("customPaint", "forceCell", "reference"):
            continue
        if not isinstance(name, str) or not name:
            raise ReconcilerError("property names must be non-empty text")
        normalized = _scalar_value(value, "property %s" % name)
        if normalized is not None:
            properties[name] = normalized
    properties.update(_semantic_properties(element.props.get("semantics")))
    properties.update(_binding_properties(element.props.get("bindings")))
    return properties


def _semantic_properties(value: Any) -> Dict[str, Mapping[str, Any]]:
    if value is None:
        return {}
    source = _mapping(value, "semantics")
    allowed = {
        "checked",
        "description",
        "disabled",
        "expanded",
        "label",
        "name",
        "role",
        "selected",
        "sensitive",
        "value",
    }
    for name in source:
        if name not in allowed:
            raise ReconcilerError("semantics key %s is unknown" % name)
    role = source.get("role")
    if not is_semantic_role(role):
        raise ReconcilerError("semantics.role must be a canonical semantic role")
    properties: Dict[str, Mapping[str, Any]] = {"semanticRole": _text_value(role, "semantics.role")}
    name = "name" if source.get("name") is not None else "label"
    if name in source:
        properties["semanticName"] = _text_value(source[name], "semantics.%s" % name)
    for source_name, native_name in (("value", "semanticValue"), ("description", "semanticDescription")):
        if source_name in source and source[source_name] is not None:
            properties[native_name] = _text_value(source[source_name], "semantics.%s" % source_name)
    for source_name, native_name in (
        ("checked", "semanticChecked"),
        ("disabled", "semanticDisabled"),
        ("expanded", "semanticExpanded"),
        ("selected", "semanticSelected"),
        ("sensitive", "semanticSensitive"),
    ):
        if source_name in source and source[source_name] is not None:
            properties[native_name] = _scalar_value(source[source_name], "semantics.%s" % source_name)
    return properties


def _binding_properties(value: Any) -> Dict[str, Mapping[str, Any]]:
    if value is None:
        return {}
    if not isinstance(value, (list, tuple)) or len(value) != 1:
        raise ReconcilerError("bindings must contain exactly one keyboard binding")
    binding = _mapping(value[0], "bindings[0]")
    for name in binding:
        if name not in ("actionId", "commandId", "keyboardRoutes"):
            raise ReconcilerError("bindings key %s is unknown" % name)
    action_id = binding.get("actionId")
    command_id = binding.get("commandId")
    routes = binding.get("keyboardRoutes")
    if not isinstance(action_id, str) or not action_id:
        raise ReconcilerError("bindings[0].actionId must be text")
    if not isinstance(command_id, str) or not command_id:
        raise ReconcilerError("bindings[0].commandId must be text")
    if not isinstance(routes, (list, tuple)) or len(routes) != 1:
        raise ReconcilerError("bindings[0].keyboardRoutes must contain one route")
    route = _mapping(routes[0], "bindings[0].keyboardRoutes[0]")
    if len(route) != 1 or "keys" not in route:
        raise ReconcilerError("bindings[0].keyboardRoutes[0] must contain only keys")
    keys = route["keys"]
    if not isinstance(keys, (list, tuple)) or len(keys) != 1 or not isinstance(keys[0], str) or not keys[0]:
        raise ReconcilerError("bindings[0].keyboardRoutes[0].keys must contain one key")
    return {
        "actionId": _text_value(action_id, "bindings[0].actionId"),
        "commandId": _text_value(command_id, "bindings[0].commandId"),
        "inputKey": _text_value(keys[0], "bindings[0].keyboardRoutes[0].keys[0]"),
        "inputRoute": _text_value("keyboard", "bindings[0].inputRoute"),
    }


def _style_map(value: Any) -> Dict[str, Mapping[str, Any]]:
    if value is None:
        return {}
    source = _mapping(value, "style")
    for name in source:
        _require_style_key(name, _STYLE_ROOT_KEYS, "style")

    styles: Dict[str, Mapping[str, Any]] = {}
    layout = _optional_mapping(source.get("layout"), "style.layout")
    if layout is not None:
        for name, item in layout.items():
            _require_style_key(name, _STYLE_LAYOUT_KEYS, "style.layout")
            _validate_style_metadata(name, item, _STYLE_LAYOUT_SCHEMA, "style.layout.%s" % name)
            normalized = _layout_style_value(name, item)
            if normalized is not None:
                styles[name] = normalized

    paint = _optional_mapping(source.get("paint"), "style.paint")
    if paint is not None:
        for name, item in paint.items():
            _require_style_key(name, _STYLE_PAINT_KEYS, "style.paint")
            _validate_style_metadata(name, item, _STYLE_PAINT_SCHEMA, "style.paint.%s" % name)
            normalized = _paint_style_value(name, item)
            if normalized is not None:
                styles[name] = normalized

    interaction = _optional_mapping(source.get("interaction"), "style.interaction")
    if interaction is not None:
        for name, item in interaction.items():
            _require_style_key(name, _STYLE_INTERACTION_KEYS, "style.interaction")
            _validate_style_metadata(
                name, item, _STYLE_INTERACTION_SCHEMA, "style.interaction.%s" % name
            )
            normalized = _interaction_style_value(name, item)
            if normalized is not None:
                styles[name] = normalized

    glyph_profile = source.get("glyphProfile")
    if glyph_profile is not None:
        _validate_style_metadata(
            "glyphProfile", glyph_profile, _STYLE_GLYPH_SCHEMA, "style.glyphProfile"
        )
        styles["glyphProfile"] = _text_value(glyph_profile, "style.glyphProfile")
    return styles


def _scalar_value(value: Any, label: str) -> Optional[Mapping[str, Any]]:
    if value is None:
        return None
    if isinstance(value, bool):
        return {"kind": "bool", "value": value}
    if isinstance(value, int):
        return _integer_value(value, label)
    if isinstance(value, str):
        return _text_value(value, label)
    raise ReconcilerError("%s must be null, boolean, integer, or text" % label)


def _mapping(value: Any, label: str) -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        raise ReconcilerError("%s must be a bounded object" % label)
    return value


def _optional_mapping(value: Any, label: str) -> Optional[Mapping[str, Any]]:
    if value is None:
        return None
    return _mapping(value, label)


def _require_style_key(name: Any, allowed: frozenset, label: str) -> None:
    if not isinstance(name, str) or not name:
        raise ReconcilerError("%s keys must be non-empty text" % label)
    if name not in allowed:
        raise ReconcilerError("%s key %s is unknown" % (label, name))


def _validate_style_metadata(
    name: str, value: Any, schema: Mapping[str, Mapping[str, Any]], label: str
) -> None:
    if value is None:
        return
    metadata = schema[name]
    enum_values = metadata.get("enumValues")
    if name == "emphasis":
        if not isinstance(value, (list, tuple)) or not all(
            isinstance(item, str) and item in enum_values for item in value
        ):
            raise ReconcilerError("%s must contain only canonical emphasis values" % label)
        return
    if name == "truncate":
        if not isinstance(value, bool):
            raise ReconcilerError("%s must be boolean" % label)
        return
    if enum_values is not None and (not isinstance(value, str) or value not in enum_values):
        raise ReconcilerError("%s must be one of %s" % (label, ", ".join(enum_values)))
    bounds = metadata.get("bounds")
    if metadata.get("valueKind") == "integer" and bounds is not None:
        if (
            not isinstance(value, int)
            or isinstance(value, bool)
            or not bounds[0] <= value <= bounds[1]
        ):
            raise ReconcilerError(
                "%s must be an integer from %d through %d" % (label, bounds[0], bounds[1])
            )


def _layout_style_value(name: str, value: Any) -> Optional[Mapping[str, Any]]:
    if value is None:
        return None
    if name in ("width", "height"):
        return _length_value(value, "style.layout.%s" % name)
    if name in ("align", "direction", "justify", "textAlign", "overflow", "overflowX", "overflowY"):
        return _text_value(value, "style.layout.%s" % name)
    return _integer_value_for_style(value, "style.layout.%s" % name)


def _paint_style_value(name: str, value: Any) -> Optional[Mapping[str, Any]]:
    if value is None:
        return None
    if name == "truncate":
        if not isinstance(value, bool):
            raise ReconcilerError("style.paint.truncate must be boolean")
        return {"kind": "bool", "value": value}
    if name == "emphasis":
        if not isinstance(value, (list, tuple)) or not all(isinstance(item, str) for item in value):
            raise ReconcilerError("style.paint.emphasis must be a text array")
        return _text_value(" ".join(value), "style.paint.emphasis")
    if name in ("borderWidth", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "opacity", "radius"):
        return _integer_value_for_style(value, "style.paint.%s" % name)
    return _text_value(value, "style.paint.%s" % name)


def _interaction_style_value(name: str, value: Any) -> Optional[Mapping[str, Any]]:
    if value is None:
        return None
    if name == "pointerEvents":
        return _text_value(value, "style.interaction.pointerEvents")
    if not isinstance(value, bool):
        raise ReconcilerError("style.interaction.%s must be boolean" % name)
    return {"kind": "bool", "value": value}


def _length_value(value: Any, label: str) -> Mapping[str, Any]:
    source = _mapping(value, label)
    kind = source.get("kind")
    if not isinstance(kind, str):
        raise ReconcilerError("%s.kind must be text" % label)
    if kind == "auto":
        _require_length_fields(source, ("kind",), label)
        return _text_value("auto", label)
    if kind == "cells":
        _require_length_fields(source, ("kind", "value"), label)
        return _length_token(source, "value", "cells", label)
    if kind == "percent":
        _require_length_fields(source, ("kind", "basisPoints"), label)
        return _length_token(source, "basisPoints", "percent", label)
    if kind == "fraction":
        _require_length_fields(source, ("kind", "weight"), label)
        return _length_token(source, "weight", "fraction", label)
    raise ReconcilerError("%s.kind is unknown" % label)


def _require_length_fields(source: Mapping[str, Any], allowed: Tuple[str, ...], label: str) -> None:
    for name in source:
        if not isinstance(name, str) or name not in allowed:
            raise ReconcilerError("%s key %s is unknown" % (label, name))


def _length_token(source: Mapping[str, Any], field: str, kind: str, label: str) -> Mapping[str, Any]:
    if field not in source:
        raise ReconcilerError("%s.%s must be an integer" % (label, kind))
    integer = _integer_value(source[field], "%s.%s" % (label, kind))
    return _text_value("%s:%d" % (kind, integer["value"]), label)


def _integer_value_for_style(value: Any, label: str) -> Mapping[str, Any]:
    if not isinstance(value, int) or isinstance(value, bool):
        raise ReconcilerError("%s must be an integer" % label)
    return _integer_value(value, label)


def _integer_value(value: Any, label: str) -> Mapping[str, Any]:
    if not isinstance(value, int) or isinstance(value, bool) or value < MIN_I64 or value > MAX_I64:
        raise ReconcilerError("%s must be a signed 64-bit integer" % label)
    return {"kind": "integer", "value": value}


def _text_value(value: Any, label: str) -> Mapping[str, Any]:
    if not isinstance(value, str):
        raise ReconcilerError("%s must be text" % label)
    if len(value.encode("utf-8")) > MAX_TEXT_BYTES:
        raise ReconcilerError("%s exceeds its byte limit" % label)
    return {"kind": "text", "value": value}


def _property_map_text_bytes(values: Mapping[str, Mapping[str, Any]]) -> int:
    return sum(len(name.encode("utf-8")) + _property_value_text_bytes(value) for name, value in values.items())


def _property_value_text_bytes(value: Mapping[str, Any]) -> int:
    kind = value.get("kind")
    if kind == "text":
        return len(value["value"].encode("utf-8"))
    if kind == "bytes":
        return len(value["value"])
    return 0


def _removed_ancestor(record: _Record, removed: set, previous: Mapping[str, _Record]) -> bool:
    parent = record.parent
    while parent is not None:
        if parent in removed:
            return True
        ancestor = previous.get(parent)
        if ancestor is None:
            return True
        parent = ancestor.parent
    return False


def _replaced_ancestor(
    record: _Record,
    next_records: Mapping[str, _Record],
    previous: Mapping[str, _Record],
) -> bool:
    parent = record.parent
    while parent is not None:
        old_parent = previous.get(parent)
        next_parent = next_records.get(parent)
        if old_parent is None or next_parent is None or old_parent.handle != next_parent.handle:
            return True
        parent = old_parent.parent
    return False


def _create_operations(record: _Record, records: Mapping[str, _Record]) -> list:
    operations = []
    if record.identity == "root":
        operations.append({"kind": "create-root", "handle": record.handle})
    elif record.element.kind in ("text", "input"):
        operations.append({"kind": "create-text", "handle": record.handle, "parent": records[record.parent].handle, "text": record.text or ""})
    else:
        operations.append({"kind": "create-view", "handle": record.handle, "parent": records[record.parent].handle})
    if record.class_name is not None:
        operations.append({"kind": "set-style-classes", "handle": record.handle, "source": record.class_name})
    if record.callback_token is not None:
        operations.append({"kind": "callback-token", "handle": record.handle, "token": record.callback_token})
    operations.extend(_property_operations(record.handle, record.properties, {}, "property"))
    operations.extend(_property_operations(record.handle, record.styles, {}, "style"))
    if record.custom_paint is not None:
        operations.append({"kind": "set-custom-paint", "handle": record.handle, "value": record.custom_paint})
    return operations


def _update_operations(previous: _Record, record: _Record) -> list:
    operations = []
    if record.text != previous.text and record.text is not None:
        operations.append({"kind": "set-text", "handle": record.handle, "text": record.text})
    if record.class_name != previous.class_name:
        if record.class_name is not None:
            operations.append({"kind": "set-style-classes", "handle": record.handle, "source": record.class_name})
        else:
            operations.append({"kind": "set-style-classes", "handle": record.handle, "source": ""})
    if record.callback_token != previous.callback_token and record.callback_token is not None:
        operations.append({"kind": "callback-token", "handle": record.handle, "token": record.callback_token})
    operations.extend(_property_operations(record.handle, record.properties, previous.properties, "property"))
    operations.extend(_property_operations(record.handle, record.styles, previous.styles, "style"))
    if record.custom_paint_fingerprint != previous.custom_paint_fingerprint:
        operations.append({"kind": "set-custom-paint", "handle": record.handle, "value": record.custom_paint})
    return operations


def _property_operations(
    handle: Handle,
    next_values: Mapping[str, Mapping[str, Any]],
    previous_values: Mapping[str, Mapping[str, Any]],
    kind: str,
) -> list:
    operations = []
    remove_kind = "remove-%s" % kind
    set_kind = "set-%s" % kind
    for name in sorted(previous_values):
        if name not in next_values:
            operations.append({"kind": remove_kind, "handle": handle, "name": name})
    for name in sorted(next_values):
        value = next_values[name]
        if previous_values.get(name) == value:
            continue
        operations.append({"kind": set_kind, "handle": handle, "name": name, "value": value})
    return operations


def _order_operations(record: _Record, records: Mapping[str, _Record], current_children: Sequence[Handle]) -> list:
    members = list(current_children)
    operations = []
    for child_identity in record.children:
        child = records[child_identity]
        if child.handle not in members:
            members.append(child.handle)
    desired = [records[identity].handle for identity in record.children]
    prefix = 0
    while prefix < len(desired) and members[prefix] == desired[prefix]:
        prefix += 1
    for child in desired[prefix:]:
        if members[-1] == child:
            continue
        operations.append({"kind": "append", "parent": record.handle, "child": child})
        members.remove(child)
        members.append(child)
    return operations


def _positive_u64(value: int, label: str) -> None:
    if not isinstance(value, int) or value <= 0 or value > MAX_U64:
        raise ReconcilerError("%s must be a non-zero uint64" % label)


def _target(handle: Handle) -> Tuple[int, int, int]:
    return handle.session, handle.node, handle.generation


def _cancel_callback_handle(handle: Any) -> None:
    if handle is None:
        return
    cancel = getattr(handle, "cancel", None)
    if callable(cancel):
        cancel()


def _freeze(value: Any, seen: Optional[set] = None) -> Any:
    if seen is None:
        seen = set()
    if isinstance(value, Mapping):
        marker = id(value)
        if marker in seen:
            raise ReconcilerError("element values cannot contain cycles")
        seen.add(marker)
        frozen = MappingProxyType({key: _freeze(item, seen) for key, item in value.items()})
        seen.remove(marker)
        return frozen
    if isinstance(value, (list, tuple)):
        marker = id(value)
        if marker in seen:
            raise ReconcilerError("element values cannot contain cycles")
        seen.add(marker)
        frozen = tuple(_freeze(item, seen) for item in value)
        seen.remove(marker)
        return frozen
    if isinstance(value, set):
        marker = id(value)
        if marker in seen:
            raise ReconcilerError("element values cannot contain cycles")
        seen.add(marker)
        frozen = frozenset(_freeze(item, seen) for item in value)
        seen.remove(marker)
        return frozen
    return value


# Keep the exported generated projections inspectable while admission uses a
# detached immutable copy that public mutation cannot alter.
_STYLE_GLYPH_SCHEMA = _freeze(_PUBLIC_STYLE_GLYPH_SCHEMA)
_STYLE_INTERACTION_SCHEMA = _freeze(_PUBLIC_STYLE_INTERACTION_SCHEMA)
_STYLE_LAYOUT_SCHEMA = _freeze(_PUBLIC_STYLE_LAYOUT_SCHEMA)
_STYLE_PAINT_SCHEMA = _freeze(_PUBLIC_STYLE_PAINT_SCHEMA)
_STYLE_GLYPH_KEYS = frozenset(_PUBLIC_STYLE_GLYPH_KEYS)
_STYLE_INTERACTION_KEYS = frozenset(_PUBLIC_STYLE_INTERACTION_KEYS)
_STYLE_LAYOUT_KEYS = frozenset(_PUBLIC_STYLE_LAYOUT_KEYS)
_STYLE_PAINT_KEYS = frozenset(_PUBLIC_STYLE_PAINT_KEYS)
_STYLE_ROOT_KEYS = frozenset(_PUBLIC_STYLE_ROOT_KEYS)


def _fingerprint(value: Any) -> Any:
    if isinstance(value, Mapping):
        return tuple(sorted((repr(key), _fingerprint(item)) for key, item in value.items()))
    if isinstance(value, (list, tuple)):
        return tuple(_fingerprint(item) for item in value)
    if isinstance(value, (set, frozenset)):
        return tuple(sorted(_fingerprint(item) for item in value))
    try:
        hash(value)
    except TypeError:
        return repr(value)
    return value


def _text(value: str) -> bytes:
    if not isinstance(value, str):
        raise ReconcilerError("protocol text must be text")
    encoded = value.encode("utf-8")
    if len(encoded) > MAX_TEXT_BYTES:
        raise ReconcilerError("protocol text exceeds its byte limit")
    return len(encoded).to_bytes(4, "little") + encoded


def _property_value(value: Mapping[str, Any]) -> bytes:
    kind = value.get("kind")
    if kind == "bool":
        boolean = value.get("value")
        if not isinstance(boolean, bool):
            raise ReconcilerError("boolean property value is malformed")
        return bytes((0, 1 if boolean else 0))
    if kind == "integer":
        integer = value.get("value")
        if not isinstance(integer, int) or isinstance(integer, bool) or integer < MIN_I64 or integer > MAX_I64:
            raise ReconcilerError("integer property value is outside int64")
        return bytes((1,)) + integer.to_bytes(8, "little", signed=True)
    if kind == "text":
        return bytes((2,)) + _text(value.get("value"))
    if kind in ("gradient", "shadow"):
        if "value" not in value:
            raise ReconcilerError("rich property value is missing")
        try:
            return encode_gradient(value["value"]) if kind == "gradient" else encode_shadow(value["value"])
        except ValueError as error:
            raise ReconcilerError(str(error)) from error
    raise ReconcilerError("property value kind is unknown")


def _handle(handle: Handle) -> bytes:
    _positive_u64(handle.session, "session id")
    _positive_u64(handle.node, "node id")
    _positive_u64(handle.generation, "node generation")
    return b"".join(value.to_bytes(8, "little") for value in (handle.session, handle.node, handle.generation))


def _custom_paint(value: Mapping[str, Any]) -> bytes:
    payload = value.get("payload")
    bounds = value.get("bounds")
    semantics = value.get("semantics")
    fallback = value.get("fallback")
    if not isinstance(payload, Mapping) or payload.get("kind") != "text":
        raise ReconcilerError("the Python proof supports text custom-paint fallbacks")
    if not isinstance(bounds, Mapping) or not isinstance(semantics, Mapping) or not isinstance(fallback, Mapping):
        raise ReconcilerError("customPaint is incomplete")
    cell = fallback.get("cell")
    if fallback.get("kind") != "cell" or not isinstance(cell, Mapping) or cell.get("kind") != "text":
        raise ReconcilerError("customPaint requires a cell text fallback")
    result = bytearray()
    result += _text(value["id"])
    result += int(value["revision"]["major"]).to_bytes(2, "little")
    result += int(value["revision"]["minor"]).to_bytes(2, "little")
    result.append(1)
    result += _text(payload["text"])
    result += _rect(bounds)
    clip = value.get("clip")
    result.append(0 if clip is None else 1)
    if clip is not None:
        result += _rect(clip)
    result += _rect(value["damage"])
    result.append({"graphic": 0, "text": 1, "status": 2, "image": 3}[semantics["role"]])
    result += _text(semantics["label"])
    for optional in (semantics.get("value"), semantics.get("description")):
        result.append(0 if optional is None else 1)
        if optional is not None:
            result += _text(optional)
    result.append(1)
    result.append(1)
    result += _text(cell["text"])
    result += _color(cell["foreground"])
    result += _color(cell["background"])
    return bytes(result)


def _custom_paint_text_bytes(value: Mapping[str, Any]) -> int:
    payload = value.get("payload")
    semantics = value.get("semantics")
    fallback = value.get("fallback")
    if not isinstance(payload, Mapping) or payload.get("kind") != "text":
        raise ReconcilerError("the Python proof supports text custom-paint fallbacks")
    if not isinstance(semantics, Mapping) or not isinstance(fallback, Mapping):
        raise ReconcilerError("customPaint is incomplete")
    cell = fallback.get("cell")
    if fallback.get("kind") != "cell" or not isinstance(cell, Mapping) or cell.get("kind") != "text":
        raise ReconcilerError("customPaint requires a cell text fallback")
    total = _text_length(value.get("id"), "custom paint id")
    total += _text_length(payload.get("text"), "custom paint text")
    total += _text_length(semantics.get("label"), "custom paint label")
    total += sum(
        _text_length(semantics[name], "custom paint metadata")
        for name in ("value", "description")
        if semantics.get(name) is not None
    )
    return total + _text_length(cell.get("text"), "custom paint fallback text")


def _text_length(value: Any, label: str) -> int:
    if not isinstance(value, str):
        raise ReconcilerError("%s must be text" % label)
    return len(value.encode("utf-8"))


def _rect(rect: Mapping[str, Any]) -> bytes:
    return (int(rect["x"]).to_bytes(4, "little", signed=True) + int(rect["y"]).to_bytes(4, "little", signed=True) + int(rect["width"]).to_bytes(4, "little") + int(rect["height"]).to_bytes(4, "little"))


def _color(color: Mapping[str, Any]) -> bytes:
    return bytes(int(color[channel]) for channel in ("red", "green", "blue", "alpha"))


def _encode_operation(operation: Mapping[str, Any]) -> bytes:
    kind = operation["kind"]
    tags = NATIVE_WIRE_MUTATION_TAGS
    if kind == "create-root":
        return bytes((tags["createRoot"],)) + _handle(operation["handle"])
    if kind == "create-view":
        return bytes((tags["createView"],)) + _handle(operation["handle"]) + _handle(operation["parent"])
    if kind == "create-text":
        return bytes((tags["createText"],)) + _handle(operation["handle"]) + _handle(operation["parent"]) + _text(operation["text"])
    if kind == "set-text":
        return bytes((tags["setText"],)) + _handle(operation["handle"]) + _text(operation["text"])
    if kind == "append":
        return bytes((tags["append"],)) + _handle(operation["parent"]) + _handle(operation["child"])
    if kind == "callback-token":
        _positive_u64(operation["token"], "callback token")
        return bytes((tags["callbackToken"],)) + _handle(operation["handle"]) + int(operation["token"]).to_bytes(8, "little")
    if kind == "delete":
        return bytes((tags["delete"],)) + _handle(operation["handle"])
    if kind == "insert-before":
        return bytes((tags["insertBefore"],)) + _handle(operation["parent"]) + _handle(operation["child"]) + _handle(operation["before"])
    if kind == "set-style-classes":
        return bytes((tags["setStyleClasses"],)) + _handle(operation["handle"]) + _text(operation["source"])
    if kind in ("set-property", "set-style"):
        if operation["value"].get("kind") in ("gradient", "shadow") and kind != "set-style":
            raise ReconcilerError("rich paint values require set-style")
        tag = tags["setProperty"] if kind == "set-property" else tags["setStyle"]
        return bytes((tag,)) + _handle(operation["handle"]) + _text(operation["name"]) + _property_value(operation["value"])
    if kind in ("remove-property", "remove-style"):
        tag = tags["removeProperty"] if kind == "remove-property" else tags["removeStyle"]
        return bytes((tag,)) + _handle(operation["handle"]) + _text(operation["name"])
    if kind == "set-custom-paint":
        value = operation["value"]
        return bytes((tags["setCustomPaint"],)) + _handle(operation["handle"]) + (b"\x00" if value is None else b"\x01" + _custom_paint(value))
    if kind == "commit":
        _positive_u64(operation["transaction"], "transaction")
        return bytes((tags["commit"],)) + int(operation["transaction"]).to_bytes(8, "little")
    raise ReconcilerError("unsupported mutation operation: %s" % kind)


def _encode_batch(operations: Sequence[Mapping[str, Any]]) -> bytes:
    if not operations or len(operations) > MAX_RECORDS or operations[-1]["kind"] != "commit":
        raise ReconcilerError("mutation batch must end in one commit")
    text_bytes = 0
    result = bytearray(NATIVE_WIRE_MUTATION_MAGIC)
    revision = NATIVE_WIRE_PROTOCOL_REVISION
    result += int(revision["major"]).to_bytes(2, "little")
    result += int(revision["minor"]).to_bytes(2, "little")
    result += len(operations).to_bytes(2, "little")
    for operation in operations:
        text_bytes += _operation_text_bytes(operation)
        if text_bytes > MAX_TEXT_BYTES:
            raise ReconcilerError("mutation text exceeds its aggregate byte limit")
        chunk = _encode_operation(operation)
        if len(result) + len(chunk) > NATIVE_WIRE_LIMITS["maxBatchBytes"]:
            raise ReconcilerError("mutation batch exceeds its byte limit")
        result += chunk
    return bytes(result)


def _operation_text_bytes(operation: Mapping[str, Any]) -> int:
    kind = operation["kind"]
    if kind in ("create-text", "set-text"):
        return len(operation["text"].encode("utf-8"))
    if kind == "set-style-classes":
        return len(operation["source"].encode("utf-8"))
    if kind in ("set-property", "set-style"):
        return len(operation["name"].encode("utf-8")) + _property_value_text_bytes(operation["value"])
    if kind in ("remove-property", "remove-style"):
        return len(operation["name"].encode("utf-8"))
    if kind == "set-custom-paint" and operation["value"] is not None:
        return _custom_paint_text_bytes(operation["value"])
    return 0
