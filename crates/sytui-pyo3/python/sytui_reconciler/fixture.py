"""Shared tiny semantic fixture used by Python reconciler smoke tests."""

from typing import Any, Dict, Optional

from .reconciler import Element, Handle, text, view
from .wire import (
    NATIVE_WIRE_EVENT_MAGIC,
    NATIVE_WIRE_EVENT_TAGS,
    NATIVE_WIRE_LIMITS,
    NATIVE_WIRE_PROTOCOL_REVISION,
)

STYLE_CLASSES = "col gap-1"
STATUS_CLASSES = "fg-text bg-(--accent)"


def small_scene(label: str = "ready", *, forced: bool = False) -> Element:
    children = [text(label, key="status", className=STATUS_CLASSES)]
    if forced:
        children.append(forced_cell("PY", key="paint"))
    return view(*children, key="root", className=STYLE_CLASSES)


def forced_cell(value: str = "PY", *, key: Optional[str] = "paint") -> Element:
    bounds = {"x": 0, "y": 0, "width": max(1, len(value)), "height": 1}
    color = {"red": 255, "green": 255, "blue": 255, "alpha": 255}
    background = {"red": 0, "green": 0, "blue": 0, "alpha": 255}
    paint: Dict[str, Any] = {
        "id": "python.forced-cell",
        "revision": {"major": 0, "minor": 1},
        "payload": {"kind": "text", "text": value},
        "bounds": bounds,
        "clip": None,
        "damage": bounds,
        "semantics": {"role": "text", "label": "python forced cell", "value": None, "description": None},
        "fallback": {"kind": "cell", "cell": {"kind": "text", "text": value, "foreground": color, "background": background}},
    }
    return Element("custom-paint", {"customPaint": paint, "forceCell": True}, (), key)


def key_event_batch(
    session: int,
    handle: Handle,
    token: int,
    *,
    sequence: int = 1,
    key: str = "Enter",
    modifiers: int = 0,
    revision: Optional[Dict[str, int]] = None,
) -> bytes:
    target = handle.session == session
    body = bytearray((NATIVE_WIRE_EVENT_TAGS["key"],))
    body += sequence.to_bytes(8, "little")
    body.append(1 if target else 0)
    if target:
        body += handle.session.to_bytes(8, "little") + handle.node.to_bytes(8, "little") + handle.generation.to_bytes(8, "little")
    body.append(1)
    body += token.to_bytes(8, "little")
    encoded_key = key.encode("utf-8")
    body += len(encoded_key).to_bytes(4, "little") + encoded_key
    body.append(0)
    if not isinstance(modifiers, int) or not 0 <= modifiers <= 0xFFFF:
        raise ValueError("event modifier bits must fit in an unsigned 16-bit field")
    body += modifiers.to_bytes(2, "little")
    body.append(0)
    wire_revision = NATIVE_WIRE_PROTOCOL_REVISION if revision is None else revision
    result = NATIVE_WIRE_EVENT_MAGIC + int(wire_revision["major"]).to_bytes(2, "little") + int(wire_revision["minor"]).to_bytes(2, "little") + (1).to_bytes(2, "little") + body
    if len(result) > NATIVE_WIRE_LIMITS["maxEventBytes"]:
        raise ValueError("event batch exceeds its byte limit")
    return result


def focus_event_batch(
    session: int, handle: Handle, *, sequence: int = 1, focused: bool = True
) -> bytes:
    target = handle.session == session
    body = bytearray((NATIVE_WIRE_EVENT_TAGS["focus"],))
    body += sequence.to_bytes(8, "little")
    body.append(1 if target else 0)
    if target:
        body += (
            handle.session.to_bytes(8, "little")
            + handle.node.to_bytes(8, "little")
            + handle.generation.to_bytes(8, "little")
        )
    body.append(1 if focused else 0)
    revision = NATIVE_WIRE_PROTOCOL_REVISION
    result = (
        NATIVE_WIRE_EVENT_MAGIC
        + int(revision["major"]).to_bytes(2, "little")
        + int(revision["minor"]).to_bytes(2, "little")
        + (1).to_bytes(2, "little")
        + body
    )
    if len(result) > NATIVE_WIRE_LIMITS["maxEventBytes"]:
        raise ValueError("event batch exceeds its byte limit")
    return result


def command_event_batch(
    session: int, handle: Handle, token: int, command: str, *, sequence: int = 1
) -> bytes:
    target = handle.session == session
    body = bytearray((NATIVE_WIRE_EVENT_TAGS["command"],))
    body += sequence.to_bytes(8, "little")
    body.append(1 if target else 0)
    if target:
        body += (
            handle.session.to_bytes(8, "little")
            + handle.node.to_bytes(8, "little")
            + handle.generation.to_bytes(8, "little")
        )
    body += token.to_bytes(8, "little")
    encoded_command = command.encode("utf-8")
    body += len(encoded_command).to_bytes(4, "little") + encoded_command
    body.append(0)
    revision = NATIVE_WIRE_PROTOCOL_REVISION
    result = (
        NATIVE_WIRE_EVENT_MAGIC
        + int(revision["major"]).to_bytes(2, "little")
        + int(revision["minor"]).to_bytes(2, "little")
        + (1).to_bytes(2, "little")
        + body
    )
    if len(result) > NATIVE_WIRE_LIMITS["maxEventBytes"]:
        raise ValueError("event batch exceeds its byte limit")
    return result
