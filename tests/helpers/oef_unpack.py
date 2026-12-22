#!/usr/bin/env python3
"""A standalone OEF 0.1 reader for packed stitch programs (SPEC.md §5.5).

Written from the spec alone, with the standard library only, to show that
another implementation can read what @threadready/oef writes. It opens a
package, expands every packed program into inline ops, and prints counts
(or, with --json, the expanded document).

    python3 oef_unpack.py [--json] FILE...
"""

import json
import sys
import zipfile

TAGS = {1: "stitch", 2: "jump", 3: "sequin", 4: "trim", 5: "stop", 6: "color"}


class PackedError(Exception):
    pass


def read_varint(data, pos, end):
    """Unsigned LEB128, at most 5 bytes and 32 bits."""
    value = 0
    for i in range(5):
        if pos >= end:
            raise PackedError("record runs past the end of the program")
        b = data[pos]
        pos += 1
        value |= (b & 0x7F) << (7 * i)
        if b < 0x80:
            if value > 0xFFFFFFFF:
                raise PackedError("varint does not fit in 32 bits")
            return value, pos
    raise PackedError("varint longer than 5 bytes")


def unzigzag(u):
    return (u >> 1) ^ -(u & 1)


def decode(data, start, end, threads):
    ops, pos, x, y = [], start, 0, 0
    while pos < end:
        tag = data[pos]
        pos += 1
        name = TAGS.get(tag)
        if name is None:
            raise PackedError("unknown tag 0x%02x" % tag)
        if tag <= 3:
            n, pos = read_varint(data, pos, end)
            if n < 1:
                raise PackedError("a point record needs at least 1 point")
            xy = []
            for _ in range(n):
                dx, pos = read_varint(data, pos, end)
                dy, pos = read_varint(data, pos, end)
                x += unzigzag(dx)
                y += unzigzag(dy)
                xy += [x, y]
            ops.append({"op": name, "xy": xy})
        elif tag == 6:
            t, pos = read_varint(data, pos, end)
            if t >= len(threads):
                raise PackedError("thread index %d out of range" % t)
            ops.append({"op": "color", "thread": threads[t]["id"]})
        else:
            ops.append({"op": name})
    return ops


def program_slots(doc, kind):
    """(pointer, holder, key) for every place a stitch program can be (SPEC.md §5)."""

    def objects(lst, base):
        for i, o in enumerate(lst if isinstance(lst, list) else []):
            if not isinstance(o, dict):
                continue
            if isinstance(o.get("stitches"), dict):
                yield "%s/%d/stitches" % (base, i), o, "stitches"
            yield from objects(o.get("children"), "%s/%d/children" % (base, i))

    if kind == "design":
        yield from objects(doc.get("objects"), "/objects")
        if isinstance(doc.get("stitches"), dict):
            yield "/stitches", doc, "stitches"
    else:
        for g, glyph in enumerate(doc.get("glyphs") or []):
            if not isinstance(glyph, dict):
                continue
            yield from objects(glyph.get("objects"), "/glyphs/%d/objects" % g)
            for k, s in enumerate(glyph.get("stitches") or []):
                if isinstance(s, dict) and isinstance(s.get("program"), dict):
                    yield "/glyphs/%d/stitches/%d/program" % (g, k), s, "program"


def unpack(path):
    with zipfile.ZipFile(path) as z:
        manifest = json.loads(z.read("manifest.json"))
        kind, doc_path = manifest["type"], manifest["document"]
        doc = json.loads(z.read(doc_path))
        roles = {p["path"]: p.get("role") for p in manifest.get("parts", [])}
        parts, stats = {}, {"programs": 0, "packed": 0, "inline": 0, "ops": {}, "points": 0}
        for pointer, holder, key in list(program_slots(doc, kind)):
            program = holder[key]
            ref = program.get("packed")
            stats["programs"] += 1
            if ref is not None:
                if "ops" in program:
                    raise PackedError("%s: ops and packed" % pointer)
                part, offset, length = ref["part"], ref["offset"], ref["length"]
                if roles.get(part) != "stitches":
                    raise PackedError("%s: %s is not a stitches part" % (pointer, part))
                if part not in parts:
                    parts[part] = z.read(part)
                data = parts[part]
                if offset < 0 or length < 0 or offset + length > len(data):
                    raise PackedError("%s: range outside %s" % (pointer, part))
                try:
                    ops = decode(data, offset, offset + length, doc["threads"])
                except PackedError as e:
                    raise PackedError("%s: %s" % (pointer, e))
                # ops takes the place of packed; the other members stay as they are.
                holder[key] = {("ops" if k == "packed" else k): (ops if k == "packed" else v) for k, v in program.items()}
                stats["packed"] += 1
            else:
                stats["inline"] += 1
            for op in holder[key].get("ops", []):
                name = op.get("op")
                stats["ops"][name] = stats["ops"].get(name, 0) + 1
                if isinstance(op.get("xy"), list):
                    stats["points"] += len(op["xy"]) // 2
        return doc, stats


def main(argv):
    as_json = "--json" in argv
    files = [a for a in argv if a != "--json"]
    if not files:
        print(__doc__.strip().splitlines()[-1].strip(), file=sys.stderr)
        return 2
    for path in files:
        doc, stats = unpack(path)
        if as_json:
            print(json.dumps(doc, ensure_ascii=False, separators=(",", ":")))
        else:
            print(json.dumps({"file": path, **stats}, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
