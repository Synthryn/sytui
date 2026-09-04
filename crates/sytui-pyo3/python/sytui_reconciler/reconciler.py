"""Minimal keyed tree reconciliation for the PyO3 session adapter.

Python owns component functions, state, and callback registration. Rust owns
layout, style resolution, input routing, and cell/frame semantics.
"""

from dataclasses import dataclass, field
from functools import wraps
from types import MappingProxyType
from typing import Any, Callable, Dict, Mapping, Optional, Sequence, Tuple

from .wire import NATIVE_WIRE_LIMITS, NATIVE_WIRE_MUTATION_MAGIC, NATIVE_WIRE_MUTATION_TAGS

MAX_U64 = (1 << 64) - 1
MAX_TEXT_BYTES = NATIVE_WIRE_LIMITS["maxTextBytes"]
MAX_RECORDS = NATIVE_WIRE_LIMITS["maxRecords"]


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
        object.__setattr__(self, "props", MappingProxyType(dict(self.props)))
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


@dataclass
class _Record:
    identity: str
    element: Element
    handle: Handle
    parent: Optional[str]
    children: Tuple[str, ...]
    text: Optional[str]
    class_name: Optional[str]
    custom_paint: Optional[Mapping[str, Any]]
    callback_token: Optional[int]


class Reconciler:
    """Retain keyed identities and submit coarse protocol batches to Rust."""

    def __init__(self, session: Optional[Any] = None, session_id: Optional[int] = None) -> None:
        self._session = session
        self._session_id = session_id or (session.session_id() if session is not None else 1)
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

    def bind_callback(self, identity: str, callback: Callable[[Any], Any]) -> None:
        if not isinstance(identity, str) or not identity:
            raise ReconcilerError("callback identity must be non-empty text")
        if not callable(callback):
            raise TypeError("callback must be callable")
        self._callbacks[identity] = callback

    def unbind_callback(self, identity: str) -> bool:
        self._callbacks.pop(identity, None)
        self._callback_tokens.pop(identity, None)
        self._callback_functions.pop(identity, None)
        handle = self._callback_handles.pop(identity, None)
        if handle is None:
            return False
        cancel = getattr(handle, "cancel", None)
        if callable(cancel):
            cancel()
        return True

    def render(self, render: Callable[[Mapping[str, Any]], Element], props: Optional[Mapping[str, Any]] = None) -> Reconciliation:
        return self.reconcile(render({} if props is None else props))

    def reconcile(self, root: Element) -> Reconciliation:
        if not isinstance(root, Element):
            raise ReconcilerError("reconciliation requires an Element root")
        next_records: Dict[str, _Record] = {}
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
                    if child in next_records and self._records[child].handle == next_records[child].handle
                )
            operations.extend(_order_operations(record, next_records, current_children))
        transaction = self._next_transaction
        operations.append({"kind": "commit", "transaction": transaction})
        encoded = _encode_batch(operations)
        if self._session is not None:
            self._session.submit(encoded)
        self._records = next_records
        self._next_transaction += 1
        return Reconciliation(root, encoded, tuple(operations), MappingProxyType({key: value.handle for key, value in next_records.items()}))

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
        record = _Record(identity, element, handle, parent, (), element_text, class_name, custom_paint, self._callback_token(identity, handle))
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

    def _callback_token(self, identity: str, handle: Handle) -> Optional[int]:
        callback = self._callbacks.get(identity)
        if callback is None:
            return None
        old = self._callback_handles.get(identity)
        token = self._callback_tokens.get(identity)
        if token is None:
            token = self._next_callback
            self._next_callback += 1
            self._callback_tokens[identity] = token
        registry = getattr(self._session, "callbacks", None) if self._session is not None else None
        target = (handle.session, handle.node, handle.generation)
        changed = self._callback_functions.get(identity) is not callback
        if registry is not None and (old is None or changed):
            if old is not None:
                cancel = getattr(old, "cancel", None)
                if callable(cancel):
                    cancel()
            register = getattr(registry, "register_with_token", None)
            if callable(register):
                self._callback_handles[identity] = register(token, callback, target)
        self._callback_functions[identity] = callback
        return token


IncrementalComponentReconciler = Reconciler


def create_component_reconciler(session: Optional[Any] = None, session_id: Optional[int] = None) -> Reconciler:
    return Reconciler(session, session_id)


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
    if record.custom_paint != previous.custom_paint:
        operations.append({"kind": "set-custom-paint", "handle": record.handle, "value": record.custom_paint})
    return operations


def _order_operations(record: _Record, records: Mapping[str, _Record], current_children: Sequence[Handle]) -> list:
    members = list(current_children)
    operations = []
    for child_identity in record.children:
        child = records[child_identity]
        if child.handle not in members:
            operations.append({"kind": "append", "parent": record.handle, "child": child.handle})
            members.append(child.handle)
    for index, child_identity in enumerate(record.children):
        child = records[child_identity]
        before = records[record.children[index + 1]].handle if index + 1 < len(record.children) else None
        if before is None:
            if members and members[-1] == child.handle:
                continue
            operations.append({"kind": "append", "parent": record.handle, "child": child.handle})
            if child.handle in members:
                members.remove(child.handle)
            members.append(child.handle)
        elif index + 1 >= len(record.children) or members.index(child.handle) + 1 < len(members) and members[members.index(child.handle) + 1] == before:
            continue
        else:
            operations.append({"kind": "insert-before", "parent": record.handle, "child": child.handle, "before": before})
            if child.handle in members:
                members.remove(child.handle)
            members.insert(members.index(before), child.handle)
    return operations


def _positive_u64(value: int, label: str) -> None:
    if not isinstance(value, int) or value <= 0 or value > MAX_U64:
        raise ReconcilerError("%s must be a non-zero uint64" % label)


def _text(value: str) -> bytes:
    if not isinstance(value, str):
        raise ReconcilerError("protocol text must be text")
    encoded = value.encode("utf-8")
    if len(encoded) > MAX_TEXT_BYTES:
        raise ReconcilerError("protocol text exceeds its byte limit")
    return len(encoded).to_bytes(4, "little") + encoded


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
    encoded = b"".join(_encode_operation(operation) for operation in operations)
    result = NATIVE_WIRE_MUTATION_MAGIC + (0).to_bytes(2, "little") + (4).to_bytes(2, "little") + len(operations).to_bytes(2, "little") + encoded
    if len(result) > NATIVE_WIRE_LIMITS["maxBatchBytes"]:
        raise ReconcilerError("mutation batch exceeds its byte limit")
    return result
