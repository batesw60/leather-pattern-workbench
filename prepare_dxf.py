"""Prepare a private inspection document from a millimetre DXF."""
import argparse
import hashlib
import json
from pathlib import Path

import ezdxf
from ezdxf import bbox
from ezdxf.path import make_path


def prepare(source):
    doc = ezdxf.readfile(source)
    if doc.units != 4:
        raise ValueError("This pilot requires a DXF with explicit millimetre units.")
    drawing = doc.modelspace()
    supported = {"LWPOLYLINE", "CIRCLE", "LINE", "ARC", "TEXT", "MTEXT", "SOLID"}
    unsupported = sorted({entity.dxftype() for entity in drawing} - supported)
    if unsupported:
        raise ValueError("Unsupported DXF entities: " + ", ".join(unsupported))
    entities = list(drawing.query("LWPOLYLINE CIRCLE LINE ARC"))
    ext = bbox.extents(entities)
    if not ext.has_data:
        raise ValueError("DXF has no supported pattern geometry.")
    shapes = []
    for entity in entities:
        kind = entity.dxftype()
        common = dict(id=entity.dxf.handle, layer=entity.dxf.layer)
        if kind == "CIRCLE":
            point = entity.dxf.center
            shapes.append(dict(common, kind="circle", cx=point.x-ext.extmin.x,
                               cy=ext.extmax.y-point.y, radius=entity.dxf.radius))
            continue
        points = [[p.x-ext.extmin.x, ext.extmax.y-p.y]
                  for p in make_path(entity).flattening(distance=0.025, segments=8)]
        if len(points) >= 2:
            shapes.append(dict(common, kind="outline", points=points,
                               closed=kind == "LWPOLYLINE" and entity.closed))
        else:
            raise ValueError(f"Degenerate source geometry: {entity.dxf.handle}")
    labels = [{"id":e.dxf.handle, "layer":e.dxf.layer,
               "text":e.plain_text(), "x":e.dxf.insert.x-ext.extmin.x,
               "y":ext.extmax.y-e.dxf.insert.y} for e in drawing.query("TEXT MTEXT")]
    reference = [{"id":e.dxf.handle, "layer":e.dxf.layer,
                  "points":[[p.x-ext.extmin.x, ext.extmax.y-p.y] for p in e.wcs_vertices()]}
                 for e in drawing.query("SOLID")]
    return dict(version=1, unit="mm", name=source.name, shapes=shapes, labels=labels, reference=reference,
                sourceSha256=hashlib.sha256(source.read_bytes()).hexdigest())


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    result = prepare(args.source)
    with args.output.open("x", encoding="utf8") as target:
        json.dump(result, target, separators=(",", ":"))
    print(f"{len(result['shapes'])} shapes, explicit {result['unit']}, SHA-256 {result['sourceSha256']}")
