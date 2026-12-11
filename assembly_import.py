"""Open calibrated assembly observations through the local workbench."""
import importlib.util
import json
import math
from pathlib import Path

from shapely.geometry import LineString, Point, Polygon

SOLVER_PATH = Path(__file__).resolve().parent / "multiview-20261204" / "reconstruct.py"
solver_spec = importlib.util.spec_from_file_location("leather_multiview_solver", SOLVER_PATH)
solver = importlib.util.module_from_spec(solver_spec)
solver_spec.loader.exec_module(solver)


def observation_project(spec):
    if not isinstance(spec, dict):
        raise ValueError("An observed piece must be a JSON object.")
    if spec.get("material_boundary_observed") is not True:
        raise ValueError("Traceable cut edges are required.")
    if spec.get("interior_inventory_observed") is not True:
        raise ValueError("An observed inventory of holes and interior paths is required.")
    views = spec.get("views")
    if not isinstance(views, list) or not 1 <= len(views) <= 16:
        raise ValueError("Include one to sixteen calibrated views for each piece.")
    for view in views:
        marks = view.get("landmarks_px") if isinstance(view, dict) else None
        if not isinstance(marks, dict) or len(marks) > 2048:
            raise ValueError("Each view needs at most 2,048 named pixel landmarks.")
    try:
        return solver.solve(spec)
    except solver.EvidenceError as error:
        raise ValueError(str(error)) from error
    except (AttributeError, IndexError, KeyError, OverflowError, TypeError, ValueError) as error:
        raise ValueError("The calibrated views or feature list are malformed.") from error


def add_geometry(current, measured, part_index, offset):
    prefix = f"piece-{part_index}-"
    for shape in measured["shapes"]:
        shape["id"] = prefix + shape["id"]
        if shape["kind"] == "circle":
            shape["cy"] += offset
        else:
            shape["points"] = [[x, y + offset] for x, y in shape["points"]]
        current["shapes"].append(shape)
    for piece in measured["ownedPieces"]:
        current["ownedPieces"].append({
            "outline": prefix + piece["outline"],
            "marks": [prefix + mark for mark in piece["marks"]],
            "paths": [prefix + path for path in piece["paths"]],
        })
    height = max(y for shape in measured["shapes"] if "points" in shape for _, y in shape["points"])
    return height + 18


def metric_point(point):
    return (isinstance(point, list) and len(point) == 2
            and all(type(value) in (int, float) and -10000 <= value <= 10000
                    and math.isfinite(value) for value in point))


def projected_outline(points, centers, openings, slits, edge_slits, outline_id, offset):
    if (not isinstance(points, list) or not 4 <= len(points) <= 8192
            or not all(map(metric_point, points))
            or points[0] != points[-1]):
        raise ValueError("A projected contour needs an explicitly closed outline in millimetres.")
    polygon = Polygon(points)
    if not polygon.is_valid or polygon.area <= 1:
        raise ValueError("The projected contour must be one simple outline.")
    min_x, min_y, _, max_y = polygon.bounds
    shape = {"id": outline_id, "kind": "outline", "closed": True,
             "origin": "projected-photo-draft",
             "points": [[x - min_x, y - min_y + offset] for x, y in points[:-1]]}
    if not isinstance(centers, list) or len(centers) > 2048 or not all(map(metric_point, centers)):
        raise ValueError("Include at most 2,048 projected punch centers in millimetres.")
    if len({tuple(center) for center in centers}) != len(centers):
        raise ValueError("Projected punch centers must be distinct.")
    if centers or openings or slits or edge_slits:
        interior = polygon.buffer(-0.25)
    if centers:
        if not all(interior.covers(Point(center)) for center in centers):
            raise ValueError("Projected punch centers must lie inside the outline with 0.25 mm clearance.")
        shape["photoCenters"] = [{"point": [x - min_x, y - min_y], "mark": None} for x, y in centers]
    if (not isinstance(openings, list) or len(openings) > 32
            or not all(isinstance(path, list) and 4 <= len(path) <= 512
                       and all(map(metric_point, path)) and path[0] == path[-1] for path in openings)
            or sum(map(len, openings)) > 2048):
        raise ValueError("Projected openings need explicitly closed contours in millimetres.")
    if openings:
        for path in openings:
            opening = Polygon(path)
            if not opening.is_valid or opening.area <= 0 or not interior.covers(opening):
                raise ValueError("Each projected opening must be simple and lie inside the outline with 0.25 mm clearance.")
        shape["photoOpenings"] = [[[x - min_x, y - min_y] for x, y in path[:-1]] for path in openings]
    for paths, from_edge, field in ((slits, False, "photoSlits"), (edge_slits, True, "photoEdgeSlits")):
        if (not isinstance(paths, list) or len(paths) > 32
                or not all(isinstance(path, list) and 2 <= len(path) <= 512
                           and all(map(metric_point, path))
                           and len({tuple(point) for point in path}) == len(path) for path in paths)
                or sum(map(len, paths)) > 2048):
            raise ValueError("Projected slits need open paths with distinct vertices in millimetres.")
        for path in paths:
            slit = LineString(path)
            if from_edge:
                mouth = Point(path[0])
                contact = polygon.boundary.intersection(slit)
                tail = Point(path[-1]) if len(path) == 2 else LineString(path[1:])
                if not (slit.is_simple and polygon.covers(slit) and contact.equals(mouth)
                        and interior.covers(tail)):
                    raise ValueError("Each edge slit must start on the outline once and then enter the piece.")
            elif not slit.is_simple or not interior.covers(slit):
                raise ValueError("Each projected slit must be simple and lie inside the outline with 0.25 mm clearance.")
        if paths:
            shape[field] = [[[x - min_x, y - min_y] for x, y in path] for path in paths]
    return shape, offset + max_y - min_y + 18


def open_review_path(path, limit):
    return (isinstance(path, list) and 2 <= len(path) <= limit
            and all(map(metric_point, path)) and path[0] != path[-1]
            and all(start != end for start, end in zip(path, path[1:])))


def projected_review(review, offset):
    required = {"edge", "slotAxes"}
    if not isinstance(review, dict) or not required <= set(review) <= required | {"transferredEdges"}:
        raise ValueError("A partial photo review needs an open edge and slot-axis observations.")
    edge, axes = review["edge"], review["slotAxes"]
    if not open_review_path(edge, 8192):
        raise ValueError("A partial photo review needs a visible open edge in millimetres.")
    if (not isinstance(axes, list) or len(axes) > 2048
            or not all(open_review_path(axis, 2) for axis in axes)):
        raise ValueError("Slot observations need two distinct endpoints in millimetres.")
    transfers = review.get("transferredEdges", [])
    if (not isinstance(transfers, list) or len(transfers) > 64
            or not all(open_review_path(path, 8192) for path in transfers)
            or sum(map(len, transfers)) > 8192):
        raise ValueError("Transferred edge observations need open paths in millimetres.")
    points = [point for path in [edge, *axes, *transfers] for point in path]
    min_x = min(x for x, _ in points)
    min_y = min(y for _, y in points)
    max_y = max(y for _, y in points)

    def position(path):
        return [[x - min_x, y - min_y + offset] for x, y in path]

    result = {"edge": position(edge), "slotAxes": [position(axis) for axis in axes]}
    if transfers:
        result["transferredEdges"] = [position(path) for path in transfers]
    return result, offset + max_y - min_y + 18


def load_assembly(data):
    spec = json.loads(data)
    if not isinstance(spec, dict):
        raise ValueError("Choose an assembly observations JSON file.")
    name = spec.get("name")
    if not isinstance(name, str) or not name.strip() or len(name) > 120:
        raise ValueError("Give the assembly a name of up to 120 characters.")
    if "pieces" not in spec:
        if "observedJoins" in spec:
            raise ValueError("Observed seams need two named assembly parts.")
        project = observation_project(spec)
        project["assemblyEvidence"] = {"draftOnly": True, "pieces": [
            {"name": name, "outline": "unfolded-piece", "missing": []},
        ]}
        return project

    parts = spec["pieces"]
    if not isinstance(parts, list) or not 1 <= len(parts) <= 12:
        raise ValueError("An assembly needs one to twelve named pieces.")
    project = {"version": 1, "unit": "mm", "name": name, "sourceKind": "calibrated-assembled-photo",
               "shapes": [], "ownedPieces": [], "assemblyEvidence": {"draftOnly": True, "pieces": []}}
    if "observedJoins" in spec:
        joins = spec["observedJoins"]
        if not isinstance(joins, list) or len(joins) > 24:
            raise ValueError("Include at most 24 observed seams.")
        for join in joins:
            if not isinstance(join, dict):
                raise ValueError("Each observed seam needs two different parts and a short note.")
            ends, note = join.get("pieces"), join.get("note")
            if (not isinstance(ends, list) or len(ends) != 2 or ends[0] == ends[1]
                    or any(type(index) is not int or not 0 <= index < len(parts) for index in ends)
                    or not isinstance(note, str) or not note.strip() or len(note) > 240):
                raise ValueError("Each observed seam needs two different parts and a short note.")
        project["assemblyEvidence"]["observedJoins"] = [
            {"pieces": join["pieces"], "note": join["note"].strip()} for join in joins
        ]
    offset = 0
    for index, part in enumerate(parts, 1):
        if not isinstance(part, dict) or not isinstance(part.get("name"), str):
            raise ValueError("Each assembly piece needs a name.")
        label = part["name"].strip()
        missing = part.get("missing", [])
        if (not label or len(label) > 120 or not isinstance(missing, list) or len(missing) > 12
                or any(not isinstance(item, str) or not item.strip() or len(item) > 240 for item in missing)):
            raise ValueError("Each piece needs a short name and concise missing observations.")
        entry = {"name": label, "outline": None, "missing": missing}
        if "cutHold" in part:
            hold = part["cutHold"]
            if not isinstance(hold, str) or not hold.strip() or len(hold) > 240:
                raise ValueError("Give the print hold a reason of up to 240 characters.")
            entry["cutHold"] = hold.strip()
        if "projectedCentersMm" in part and "projectedContourMm" not in part:
            raise ValueError("Projected punch centers need a projected contour.")
        if "projectedOpeningsMm" in part and "projectedContourMm" not in part:
            raise ValueError("Projected openings need a projected contour.")
        if "uncertainRimIndices" in part and "projectedOpeningsMm" not in part:
            raise ValueError("Uncertain rims need projected opening contours.")
        if ("projectedSlitsMm" in part or "projectedEdgeSlitsMm" in part) and "projectedContourMm" not in part:
            raise ValueError("Projected slits need a projected contour.")
        if "projectedReviewMm" in part:
            if "projectedContourMm" in part or "observations" in part or not missing:
                raise ValueError("A partial photo review needs its own missing observations and cannot define a cut outline.")
            entry.setdefault("cutHold", "Observe the full cut edge and opening rims at verified physical scale.")
            entry["projectedReview"], offset = projected_review(part["projectedReviewMm"], offset)
        elif "projectedContourMm" in part:
            if "observations" in part or not missing:
                raise ValueError("A projected contour needs its own missing observations.")
            entry.setdefault("cutHold", "Verify the flat cut edge and interior features on the leather plane.")
            entry["outline"] = f"piece-{index}-projected-outline"
            shape, offset = projected_outline(part["projectedContourMm"], part.get("projectedCentersMm", []),
                                              part.get("projectedOpeningsMm", []),
                                              part.get("projectedSlitsMm", []),
                                              part.get("projectedEdgeSlitsMm", []),
                                              entry["outline"], offset)
            if "uncertainRimIndices" in part:
                indices = part["uncertainRimIndices"]
                if (not isinstance(indices, list)
                        or not all(type(index) is int and 0 <= index < len(shape.get("photoOpenings", []))
                                   for index in indices)
                        or len(set(indices)) != len(indices)):
                    raise ValueError("Uncertain rims must name unique projected opening indices.")
                shape["uncertainRimIndices"] = indices
            project["shapes"].append(shape)
        elif "observations" in part:
            try:
                measured = observation_project(part["observations"])
            except ValueError as error:
                entry["missing"] = missing + [str(error)]
            else:
                offset = add_geometry(project, measured, index, offset)
                entry["outline"] = f"piece-{index}-unfolded-piece"
        elif not missing:
            entry["missing"] = ["Calibrated views of this piece are required."]
        project["assemblyEvidence"]["pieces"].append(entry)
    return project
