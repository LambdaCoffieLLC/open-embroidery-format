#!/usr/bin/env python3
"""Read an Open Embroidery Format file (.oed design or .oef font) with the
Python standard library alone.

This is the example from IMPLEMENTING.md: a reader that has no stitch
generator of its own, so it sews a design from the stitches the file stores
(SPEC.md §8.3 and §8.4). It shows every step a reader in any language takes:

1. identify the file from its first 70 bytes (§2.2);
2. read manifest.json and check the version (§2.4, §2.5);
3. read the document and expand packed stitch programs (§5.5);
4. for a design, join the stored stitches in sewing order (§8.3);
   for a font, list its glyphs and stitch sizes (§9).

    python3 oef_read.py FILE                 # a summary
    python3 oef_read.py --csv FILE > out.csv # a design's needle positions in mm
    python3 oef_read.py --ops FILE           # a design's stitches as one list of ops (JSON)
    python3 oef_read.py --json FILE          # the expanded document

Licensed Apache-2.0, like the rest of the reference code.
"""

import json
import sys
import zipfile

MEDIA_TYPES = {
    b"application/vnd.oef.design+zip": "design",
    b"application/vnd.oef.font+zip": "font",
}
SUPPORTED_MAJOR = 0
SUPPORTED_VERSIONS = {"0.1"}

# §12: a package comes from an untrusted source, so bound what it can make us
# decompress. The same defaults as the reference implementation.
MAX_ENTRY_SIZE = 256 * 1024 * 1024
MAX_TOTAL_SIZE = 1024 * 1024 * 1024
MAX_COMPRESSION_RATIO = 1000
RATIO_CHECK_THRESHOLD = 1024 * 1024

# The ops this reader knows (§5.1); the ones that move the needle carry `xy`.
MOVES = ("stitch", "jump", "sequin")
KNOWN_OPS = MOVES + ("color", "trim", "stop")
# Object types 0.1 defines (§6.1). Any other type can only be sewn from its cache.
KNOWN_TYPES = {"run", "satin", "fill", "applique", "lettering", "stitches", "group"}


class OefReadError(Exception):
    pass


# -- 1. Identification (§2.2) -------------------------------------------------


def sniff(head):
    """'design', 'font' or None, from a file's first 70 bytes."""
    if len(head) < 38 or head[:4] != b"PK\x03\x04" or head[30:38] != b"mimetype":
        return None
    for media_type, kind in MEDIA_TYPES.items():
        if head[38 : 38 + len(media_type)] == media_type:
            return kind
    return None


# -- 3. Packed stitch programs (§5.5) ------------------------------------------

TAGS = {1: "stitch", 2: "jump", 3: "sequin", 4: "trim", 5: "stop", 6: "color"}


def _varint(data, pos, end):
    value = 0
    for i in range(5):
        if pos >= end:
            raise OefReadError("a packed record runs past the end of its program")
        b = data[pos]
        pos += 1
        value |= (b & 0x7F) << (7 * i)
        if b < 0x80:
            if value > 0xFFFFFFFF:
                raise OefReadError("a varint does not fit in 32 bits")
            return value, pos
    raise OefReadError("a varint is longer than 5 bytes")


def _unzigzag(u):
    return (u >> 1) ^ -(u & 1)


def decode_packed(data, start, end, threads):
    """The ops of one packed program: data[start:end] of a stitches part."""
    ops, pos, x, y = [], start, 0, 0
    while pos < end:
        tag = data[pos]
        pos += 1
        name = TAGS.get(tag)
        if name is None:
            raise OefReadError("unknown packed record tag 0x%02x" % tag)
        if name in ("stitch", "jump", "sequin"):
            n, pos = _varint(data, pos, end)
            if n < 1:
                raise OefReadError("a point record needs at least one point")
            xy = []
            for _ in range(n):
                dx, pos = _varint(data, pos, end)
                dy, pos = _varint(data, pos, end)
                x += _unzigzag(dx)
                y += _unzigzag(dy)
                xy += [x, y]
            ops.append({"op": name, "xy": xy})
        elif name == "color":
            t, pos = _varint(data, pos, end)
            if t >= len(threads):
                raise OefReadError("thread index %d is out of range" % t)
            ops.append({"op": "color", "thread": threads[t]["id"]})
        else:
            ops.append({"op": name})
    return ops


def _program_holders(doc, kind):
    """(holder, key) for every place a stitch program can be (§5)."""

    def objects(items):
        for o in items if isinstance(items, list) else []:
            if not isinstance(o, dict):
                continue
            if isinstance(o.get("stitches"), dict):
                yield o, "stitches"
            yield from objects(o.get("children"))

    if kind == "design":
        yield from objects(doc.get("objects"))
        if isinstance(doc.get("stitches"), dict):
            yield doc, "stitches"
    else:
        for glyph in doc.get("glyphs") or []:
            if not isinstance(glyph, dict):
                continue
            yield from objects(glyph.get("objects"))
            for stitch_set in glyph.get("stitches") or []:
                if isinstance(stitch_set, dict) and isinstance(stitch_set.get("program"), dict):
                    yield stitch_set, "program"


# -- 2 and 3. Opening a package --------------------------------------------------


def open_package(path):
    """(kind, manifest, metadata, document), with every packed program expanded."""
    with open(path, "rb") as f:
        kind = sniff(f.read(70))
    if kind is None:
        raise OefReadError("%s is not an OEF package (no mimetype entry first)" % path)

    with zipfile.ZipFile(path) as z:
        total = 0
        for info in z.infolist():
            if info.flag_bits & 0x1:
                raise OefReadError("encrypted entries are not allowed (§2.6)")
            # Checked from the central directory before anything is inflated;
            # zipfile then stops each entry at its stated size.
            if info.file_size > MAX_ENTRY_SIZE:
                raise OefReadError("%s is %d bytes uncompressed, more than %d (§12)" % (info.filename, info.file_size, MAX_ENTRY_SIZE))
            if info.file_size > RATIO_CHECK_THRESHOLD and info.file_size > max(info.compress_size, 1) * MAX_COMPRESSION_RATIO:
                raise OefReadError("%s has an implausible compression ratio (§12)" % info.filename)
            total += info.file_size
            if total > MAX_TOTAL_SIZE:
                raise OefReadError("the package is more than %d bytes uncompressed (§12)" % MAX_TOTAL_SIZE)
        manifest = json.loads(z.read("manifest.json"))
        version = str(manifest.get("oef", ""))
        major = version.split(".")[0]
        if not major.isdigit() or int(major) != SUPPORTED_MAJOR:
            raise OefReadError("OEF version %r is not one this reader implements" % version)
        if version not in SUPPORTED_VERSIONS:
            print("warning: OEF %s is newer than this reader (0.1)" % version, file=sys.stderr)
        if manifest.get("type") != kind:
            raise OefReadError("manifest type %r disagrees with the mimetype" % manifest.get("type"))

        metadata = json.loads(z.read("metadata.json")) if "metadata.json" in z.namelist() else {}
        doc = json.loads(z.read(manifest["document"]))

        roles = {p["path"]: p.get("role") for p in manifest.get("parts", [])}
        parts = {}
        for holder, key in list(_program_holders(doc, kind)):
            program = holder[key]
            ref = program.get("packed")
            if ref is None:
                continue
            part = ref["part"]
            if roles.get(part) != "stitches":
                raise OefReadError("%s is not a stitches part" % part)
            if part not in parts:
                parts[part] = z.read(part)
            data, start = parts[part], ref["offset"]
            end = start + ref["length"]
            if start < 0 or end < start or end > len(data):
                raise OefReadError("a packed program's range is outside %s" % part)
            expanded = dict(program)
            del expanded["packed"]
            expanded["ops"] = decode_packed(data, start, end, doc.get("threads") or [])
            holder[key] = expanded
    return kind, manifest, metadata, doc


# -- 4. What to sew (§8.3), from stored stitches only ---------------------------------


def _transform_ops(ops, t):
    a, b, c, d, e, f = t
    out = []
    for op in ops:
        if op["op"] in MOVES:
            xy = op["xy"]
            moved = []
            for i in range(0, len(xy), 2):
                x, y = xy[i], xy[i + 1]
                moved += [a * x + c * y + e, b * x + d * y + f]
            op = dict(op, xy=moved)
        out.append(op)
    return out


def _known_ops(ops, where, warn):
    """The ops of a program, without the ones this reader does not know (§5.1)."""
    unknown = sorted({op.get("op") for op in ops if op.get("op") not in KNOWN_OPS}, key=str)
    if unknown:
        warn("%s has ops this reader does not know (%s); skipped, so it may not sew as intended" % (where, ", ".join(map(str, unknown))))
    return [op for op in ops if op.get("op") in KNOWN_OPS]


def _first_point(ops):
    for op in ops:
        if op["op"] in MOVES:
            return op["xy"][0], op["xy"][1]
    return None


def _last_point(ops):
    for op in reversed(ops):
        if op["op"] in MOVES:
            return op["xy"][-2], op["xy"][-1]
    return None


def design_ops(doc, warn=lambda message: print("warning: " + message, file=sys.stderr)):
    """The design's stitches in document units, as one list of ops.

    Uses the design's own `stitches` when present, else joins the top-level
    objects' stored stitches (§8.3): an object's cache (already in document
    coordinates, §4.3) or a `stitches` object's own program (in its local
    frame, so its `transform` applies, §6.8). Between objects it adds what
    §8.3 says: a jump to the next object's start, with a trim before it where
    the previous object has `trimAfter` or the jump is longer than
    `machine.trimJumpLength`; a stop for `stopBefore` after that travel; and a
    `color` op where the thread changes. A `stitches` object is joined as it is.

    This reader cannot compute digests (that needs JSON canonicalization,
    §4.8), so it cannot tell a stale cache from a current one, and warns that
    it is sewing caches it could not check. An object with no stored stitches
    needs a stitch generator, which this reader does not have: it is skipped.
    """
    if isinstance(doc.get("stitches"), dict):
        program = doc["stitches"]
        if "sourceDigest" in program:
            warn("sewing the design's cached stitches without checking their digest (§4.8); they may be stale")
        else:
            warn("the design's cached stitches carry no digest; they may not match the objects")
        return _known_ops(program["ops"], "the design's stitches", warn)

    machine = doc.get("machine") or {}
    trim_jump = machine.get("trimJumpLength")
    ops, thread, pos, trim_pending, unchecked = [], None, None, False, 0
    for obj in doc.get("objects") or []:
        if not isinstance(obj, dict) or obj.get("hidden"):
            continue
        name = "object %r" % obj.get("id")
        kind = obj.get("type")
        program = obj.get("stitches")
        if not isinstance(program, dict):
            warn("%s has no stored stitches and needs a stitch generator; skipped" % name)
            continue
        body = _known_ops(program["ops"], name, warn)
        if kind == "stitches":
            if obj.get("transform"):
                body = _transform_ops(body, obj["transform"])
        else:
            # A cache (§5.4).
            if kind not in KNOWN_TYPES and "sourceDigest" not in program:
                warn("%s is of a type this reader does not know (%r) and its cache has no digest; sewn as it is" % (name, kind))
            unchecked += 1

        start = _first_point(body)
        if kind != "stitches" and start is not None and pos is not None and start != pos:
            far = isinstance(trim_jump, (int, float)) and ((start[0] - pos[0]) ** 2 + (start[1] - pos[1]) ** 2) ** 0.5 > trim_jump
            if (trim_pending or far) and ops and ops[-1]["op"] != "trim":
                ops.append({"op": "trim"})
            ops.append({"op": "jump", "xy": [start[0], start[1]]})
            pos = start
        elif trim_pending and ops and ops[-1]["op"] != "trim":
            ops.append({"op": "trim"})
        if obj.get("stopBefore"):
            ops.append({"op": "stop"})

        owner = obj.get("thread")
        starts_with_color = next((op["op"] == "color" for op in body if op["op"] != "jump"), False)
        if owner and not starts_with_color and owner != thread:
            ops.append({"op": "color", "thread": owner})
            thread = owner
        for op in body:
            if op["op"] == "color":
                if op.get("thread") == thread:
                    continue
                thread = op.get("thread")
            ops.append(op)
        pos = _last_point(body) or pos
        trim_pending = bool(obj.get("trimAfter"))
    if trim_pending and ops and ops[-1]["op"] != "trim":
        ops.append({"op": "trim"})
    if unchecked:
        warn("sewing %d object cache(s) without checking their digests (§4.8); a cache an editor left stale would sew the old object" % unchecked)
    return ops


def needle_points(ops, units_per_mm, threads):
    """(x_mm, y_mm, op, colour) for every needle position, in sewing order."""
    colours = {t["id"]: t.get("color", "") for t in threads}
    colour = ""
    for op in ops:
        if op["op"] == "color":
            colour = colours.get(op["thread"], "")
        elif op["op"] in MOVES:
            xy = op["xy"]
            for i in range(0, len(xy), 2):
                yield xy[i] / units_per_mm, xy[i + 1] / units_per_mm, op["op"], colour


# -- Command line ---------------------------------------------------------------------


def summary(path):
    kind, manifest, metadata, doc = open_package(path)
    lines = [
        "%s: OEF %s %s, written by %s" % (path, manifest["oef"], kind, manifest["generator"].get("name")),
        "title: %s" % metadata.get("title", "(none)"),
        "licence: %s" % json.dumps(metadata.get("license")),
        "units: %s per mm" % doc["unitsPerMm"],
    ]
    if kind == "design":
        ops = design_ops(doc)
        points = sum(len(op["xy"]) // 2 for op in ops if op["op"] in ("stitch", "sequin"))
        colours = sum(1 for op in ops if op["op"] == "color")
        lines += [
            "threads: %s" % ", ".join("%s %s" % (t["id"], t.get("color")) for t in doc["threads"]),
            "objects: %d top-level" % len(doc["objects"]),
            "stitches: %d penetrations, %d colour changes" % (points, colours),
        ]
    else:
        sizes = doc.get("stitchSizes") or []
        lines += [
            "font: %s, kind %s" % (doc.get("family"), doc.get("kind")),
            "glyphs: %d (%s)" % (
                len(doc["glyphs"]),
                "".join(chr(cp) for g in doc["glyphs"] for cp in g.get("unicode") or [])[:80],
            ),
            "stitch sizes: %s" % (", ".join("%s (%g mm)" % (s["id"], s["height"] / doc["unitsPerMm"]) for s in sizes) or "none"),
        ]
    return "\n".join(lines)


def main(argv):
    flags = {a for a in argv if a.startswith("--")}
    files = [a for a in argv if not a.startswith("--")]
    if len(files) != 1 or len(flags) > 1 or flags - {"--csv", "--json", "--ops"}:
        print(__doc__, file=sys.stderr)
        return 2
    try:
        if "--json" in flags:
            print(json.dumps(open_package(files[0])[3], indent=2))
        elif flags & {"--csv", "--ops"}:
            kind, _, _, doc = open_package(files[0])
            if kind != "design":
                raise OefReadError("%s needs a design (.oed)" % flags.pop())
            if "--ops" in flags:
                print(json.dumps(design_ops(doc)))
                return 0
            print("x_mm,y_mm,op,color")
            for x, y, op, colour in needle_points(design_ops(doc), doc["unitsPerMm"], doc["threads"]):
                print("%g,%g,%s,%s" % (x, y, op, colour))
        else:
            print(summary(files[0]))
    except (OefReadError, KeyError, ValueError, zipfile.BadZipFile) as e:
        print("error: %s" % e, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
