"""Resolved rich-paint wire values; style evaluation remains native."""

from types import MappingProxyType
from typing import Mapping, Tuple


def _record(value: object, fields: Tuple[str, ...]) -> Mapping[str, object]:
    if type(value) not in (dict, MappingProxyType) or set(value) != set(fields):
        raise ValueError("rich paint requires a closed data mapping")
    return dict(value)


def _integer(value: object, minimum: int, maximum: int) -> int:
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError("rich paint number is outside its integer bounds")
    return value


def _color(value: object) -> bytes:
    if type(value) not in (dict, MappingProxyType):
        raise ValueError("rich paint color must be a data mapping")
    kind = value.get("kind")
    if kind == "default":
        _record(value, ("kind",))
        return b"\x00"
    if kind in ("ansi16", "ansi256"):
        source = _record(value, ("kind", "index"))
        index = _integer(source["index"], 0, 15 if kind == "ansi16" else 255)
        return bytes((1 if kind == "ansi16" else 2, index))
    if kind == "rgba":
        source = _record(value, ("kind", "red", "green", "blue", "alpha"))
        return bytes((3, *(_integer(source[key], 0, 255) for key in ("red", "green", "blue", "alpha"))))
    raise ValueError("rich paint color kind is unknown")


def encode_gradient(value: object) -> bytes:
    if value is None:
        return b"\x04\x00"
    source = _record(value, ("stops",))
    stops = source["stops"]
    if type(stops) not in (list, tuple) or not 1 <= len(stops) <= 256:
        raise ValueError("gradient requires 1..256 stops")
    chunks = []
    previous = 0
    for entry in stops:
        stop = _record(entry, ("position", "color"))
        position = _integer(stop["position"], previous, 10000)
        chunks.append(position.to_bytes(2, "little") + _color(stop["color"]))
        previous = position
    return b"\x04\x01" + len(chunks).to_bytes(2, "little") + b"".join(chunks)


def encode_shadow(value: object) -> bytes:
    if value is None:
        return b"\x05\x00"
    source = _record(value, ("offset", "blurRadius", "spread", "color"))
    offset = _record(source["offset"], ("x", "y"))
    x = _integer(offset["x"], -32768, 32768)
    y = _integer(offset["y"], -32768, 32768)
    blur = _integer(source["blurRadius"], 0, 32768)
    spread = _integer(source["spread"], 0, 32768)
    return (b"\x05\x01" + x.to_bytes(4, "little", signed=True)
            + y.to_bytes(4, "little", signed=True) + blur.to_bytes(4, "little")
            + spread.to_bytes(4, "little") + _color(source["color"]))
