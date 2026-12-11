"""Unfold annotated, calibrated planar views into an editable workbench draft."""
import argparse
import json
from pathlib import Path

import numpy as np
from shapely.geometry import LineString, MultiPoint, Point, Polygon


class EvidenceError(ValueError):
    pass


def fit_plane(image, plane, tolerance, redundant):
    matrix=[]
    values=[]
    for (x,y),(u,v) in zip(image,plane):
        matrix.extend(((x,y,1,0,0,0,-u*x,-u*y),(0,0,0,x,y,1,-v*x,-v*y)))
        values.extend((u,v))
    try:
        if not redundant:
            coefficients=np.linalg.solve(matrix,values)
        else:
            matrix=np.asarray(matrix)
            values=np.asarray(values)
            weights=np.ones(len(image))
            for _ in range(6):
                rows=np.repeat(np.sqrt(weights),2)
                coefficients,_,rank,_=np.linalg.lstsq(matrix*rows[:,None],values*rows,rcond=None)
                if rank!=8:
                    raise np.linalg.LinAlgError("rank-deficient calibration")
                denominator=1+image@coefficients[6:8]
                if np.any(denominator<=.15):
                    raise EvidenceError("Calibration controls do not share a consistent plane.")
                error=np.linalg.norm((matrix@coefficients-values).reshape(-1,2),axis=1)/denominator
                weights=np.minimum(1.0,tolerance/np.maximum(error,1e-8))
    except np.linalg.LinAlgError as error:
        raise EvidenceError("Calibration cannot be solved for this view.") from error
    return np.append(coefficients,1).reshape(3,3)


def rectify(view, tolerance=.30):
    corners=np.asarray(view["corners_px"],dtype=float)
    width,height=view["reference_mm"]
    if (corners.shape!=(4,2) or not np.isfinite(corners).all()
            or not np.isfinite([width,height]).all() or min(width,height)<=0):
        raise EvidenceError("Each view needs four ordered corners on a measured rectangle.")
    # Require a simple convex, nondegenerate calibration rectangle in the image.
    sides=np.roll(corners,-1,axis=0)-corners
    turns=np.cross(sides,np.roll(sides,-1,axis=0))
    if not ((turns>0).all() or (turns<0).all()) or Polygon(corners).area < 64:
        raise EvidenceError("Calibration corners must follow a clearly visible rectangle in order.")
    center=corners.mean(axis=0)
    scale=np.linalg.norm(sides,axis=1).mean()
    plane=[(0,0),(width,0),(width,height),(0,height)]
    fitted=corners.tolist()
    extra=view.get("calibration_points",[])
    if not isinstance(extra,list) or len(extra)>512:
        raise EvidenceError("A view may include up to 512 extra calibration points.")
    for point in extra:
        image=np.asarray(point.get("point_px"),dtype=float) if isinstance(point,dict) else np.empty(0)
        target=np.asarray(point.get("point_mm"),dtype=float) if isinstance(point,dict) else np.empty(0)
        if (image.shape!=(2,) or target.shape!=(2,) or not np.isfinite(image).all()
                or not np.isfinite(target).all() or np.any(target<0) or np.any(target>[width,height])):
            raise EvidenceError("Each extra calibration point needs a pixel location and coordinates inside the measured rectangle.")
        if np.min(np.linalg.norm(np.asarray(fitted)-image,axis=1))<1 or tuple(target) in plane:
            raise EvidenceError("Extra calibration points must describe distinct physical locations.")
        fitted.append(image.tolist())
        plane.append(tuple(target))
    normalized=(np.asarray(fitted)-center)/scale
    homography=fit_plane(normalized,plane,tolerance,bool(extra))
    def project(point, key):
        image=np.asarray(point,dtype=float)
        if image.shape!=(2,) or not np.isfinite(image).all():
            raise EvidenceError("Invalid image landmark "+key+".")
        u,v=(image-center)/scale
        x,y,w=homography@np.array([u,v,1])
        if w<=.15:
            raise EvidenceError("A landmark falls too far outside the calibrated plane.")
        u,v=x/w,y/w
        if not (-.25*width<=u<=1.25*width and -.25*height<=v<=1.25*height):
            raise EvidenceError("Calibration must span the measured area of each face.")
        return np.array([u,v])

    checks=view.get("calibration_checks", [])
    if not isinstance(checks, list) or len(checks)>16:
        raise EvidenceError("A view may include up to 16 independent calibration spans.")
    for index,check in enumerate(checks,1):
        endpoints=check.get("points_px") if isinstance(check,dict) else None
        length=check.get("length_mm") if isinstance(check,dict) else None
        if (not isinstance(endpoints,list) or len(endpoints)!=2
                or type(length) not in (int,float) or not np.isfinite(length) or length<=0):
            raise EvidenceError(f"Calibration span {index} needs two endpoints and a positive length in millimetres.")
        first,second=(project(point,f"calibration span {index}") for point in endpoints)
        pixels=np.asarray(endpoints,dtype=float)
        if (np.linalg.norm(pixels[0]-pixels[1])<2
                or all(np.min(np.linalg.norm(np.asarray(fitted)-point,axis=1))<1 for point in pixels)):
            reference="the fitted calibration points" if extra else "the four fitted corners"
            raise EvidenceError(f"Calibration span {index} needs distinct endpoints independent of {reference}.")
        measured=np.linalg.norm(second-first)
        if abs(measured-length)>tolerance:
            raise EvidenceError(
                f"Calibration span {index} disagrees in {view['face']}: "
                f"expected {length:.2f} mm, projected {measured:.2f} mm. "
                "Check the scale and keep the reference in the leather plane."
            )
    landmarks={key:project(point,key) for key,point in view["landmarks_px"].items()}
    if "calibration_holdout_points" in view:
        holdouts=view["calibration_holdout_points"]
        if not isinstance(holdouts,list) or not 4<=len(holdouts)<=128:
            raise EvidenceError("A calibration holdout needs four to 128 independent measured grid points.")
        targets=[]
        held_pixels=[]
        for index,holdout in enumerate(holdouts,1):
            target=np.asarray(holdout.get("point_mm"),dtype=float) if isinstance(holdout,dict) else np.empty(0)
            if (target.shape!=(2,) or not np.isfinite(target).all()
                    or np.any(target<0) or np.any(target>[width,height])):
                raise EvidenceError("Each calibration holdout needs coordinates inside the measured rectangle.")
            pixel=holdout.get("point_px")
            estimate=project(pixel,f"calibration holdout {index}")
            if (np.min(np.linalg.norm(np.asarray(fitted+held_pixels)-pixel,axis=1))<1
                    or tuple(target) in plane or tuple(target) in targets):
                raise EvidenceError("Calibration holdouts must be distinct from the fitted points and one another.")
            residual=np.linalg.norm(estimate-target)
            if residual>tolerance:
                raise EvidenceError(f"Calibration holdout {index} differs by {residual:.2f} mm in {view['face']}.")
            targets.append(tuple(target))
            held_pixels.append(pixel)
        footprint=MultiPoint(targets).convex_hull
        if footprint.geom_type!="Polygon" or not all(
                footprint.buffer(tolerance).covers(Point(point)) for point in landmarks.values()):
            raise EvidenceError("Calibration holdouts must surround the measured features in two dimensions.")
    return landmarks


def reconcile(observations,tolerance,scope):
    confirmed={}
    for name,points in observations.items():
        if any(np.linalg.norm(a-b)>tolerance for a in points for b in points):
            raise EvidenceError(f"{scope}: conflicting observations for {name}.")
        confirmed[name]=np.mean(points,axis=0)
    return confirmed


def place_face(parent,child,hinge,tolerance):
    a,b=hinge["anchors"]
    try:
        parent_a,parent_b=parent[a],parent[b]
        child_a,child_b=child[a],child[b]
        parent_inside=parent[hinge["parent_witness"]]
        child_inside=child[hinge["child_witness"]]
    except KeyError as error:
        raise EvidenceError("Missing observed fold landmark "+str(error)+".") from error
    parent_edge=parent_b-parent_a
    child_edge=child_b-child_a
    p_length,c_length=np.linalg.norm(parent_edge),np.linalg.norm(child_edge)
    if min(p_length,c_length)<1 or abs(p_length-c_length)>tolerance:
        raise EvidenceError("The shared fold length disagrees across the two faces.")
    p_side=np.cross(parent_edge,parent_inside-parent_a)/p_length
    c_side=np.cross(child_edge,child_inside-child_a)/c_length
    if min(abs(p_side),abs(c_side))<1:
        raise EvidenceError("Choose face witness points away from their common fold.")
    flip=-np.sign(p_side*c_side)
    p_vector,c_vector=parent_edge/p_length,child_edge/c_length
    p_normal=np.array([-p_vector[1],p_vector[0]])
    c_normal=np.array([-c_vector[1],c_vector[0]])
    # Align fold midpoints so small independent measurement errors are shared.
    parent_mid=(parent_a+parent_b)/2
    child_mid=(child_a+child_b)/2
    return {name:parent_mid+np.dot(point-child_mid,c_vector)*p_vector+
            flip*np.dot(point-child_mid,c_normal)*p_normal for name,point in child.items()}


def solve(spec,tolerance=.30):
    if not spec.get("material_boundary_observed") or not spec.get("interior_inventory_observed"):
        raise EvidenceError("Traceable cut edges and an observed interior-feature inventory are required.")
    captures={}
    for view in spec["views"]:
        face=captures.setdefault(view["face"],{})
        for key,point in rectify(view,tolerance).items():
            face.setdefault(key,[]).append(point)
    faces={name:reconcile(points,tolerance,name) for name,points in captures.items()}
    if spec["root_face"] not in faces:
        raise EvidenceError("No calibrated view of the root face.")
    placed={spec["root_face"]:faces[spec["root_face"]]}
    for fold in spec["folds"]:
        parent,child=fold["parent"],fold["child"]
        if parent not in placed or child not in faces or child in placed:
            raise EvidenceError("Each fold needs a new observed face attached to an already placed face.")
        placed[child]=place_face(placed[parent],faces[child],fold,tolerance)
    if set(placed)!=set(faces):
        raise EvidenceError("A calibrated material face is disconnected from the unfolded piece.")
    observed={}
    for face in placed.values():
        for name,point in face.items():
            observed.setdefault(name,[]).append(point)
    points=reconcile(observed,tolerance,"unfolded piece")
    paths=spec.get("paths",[])
    needed=list(spec["outline"])+[key for hole in spec["holes"] for key in (hole["center"],hole["edge"])]
    needed.extend(key for path in paths for key in path["points"])
    missing=sorted(set(needed)-points.keys())
    if missing:
        raise EvidenceError("Missing measured features: "+", ".join(missing))
    outline=np.array([points[name] for name in spec["outline"]])
    polygon=Polygon(outline)
    if not polygon.is_valid or polygon.area<=1:
        raise EvidenceError("The measured cut outline is not a simple printable polygon.")
    origin=outline.min(axis=0)
    shapes=[{"id":"unfolded-piece","kind":"outline","closed":True,
             "origin":"measured-photo-draft","points":(outline-origin).tolist()}]
    for index,hole in enumerate(spec["holes"]):
        center=points[hole["center"]]
        radius=np.linalg.norm(center-points[hole["edge"]])
        if radius<=0.1:
            raise EvidenceError("A hole radius could not be measured.")
        if not polygon.contains(Point(center).buffer(radius+.25)):
            raise EvidenceError("A measured hole overlaps or lies too close to the cut outline.")
        x,y=center-origin
        shapes.append({"id":f"hole-{index+1}","kind":"circle","cx":x,"cy":y,"radius":radius})
    marks=[shape["id"] for shape in shapes[1:]]
    inner=[]
    for index,path in enumerate(paths,1):
        coords=np.array([points[key] for key in path["points"]])
        closed=path["closed"]
        edge_connected=path.get("edge_connected",False)
        if type(edge_connected) is not bool:
            raise EvidenceError("An edge-connected path needs a boolean edge_connected flag.")
        stroke=LineString(np.vstack((coords,coords[0])) if closed else coords)
        if edge_connected:
            mouth=Point(coords[0])
            tail=Point(coords[-1]) if len(coords)==2 else LineString(coords[1:])
            if (closed or path["points"][0] not in spec["outline"] or not stroke.is_simple
                    or not polygon.covers(stroke) or not polygon.boundary.intersection(stroke).equals(mouth)
                    or not polygon.buffer(-.25).covers(tail)):
                raise EvidenceError("A measured edge slit must start at one observed outline landmark and enter the piece.")
        elif not stroke.is_simple or not polygon.contains(stroke):
            raise EvidenceError("A measured interior path crosses itself or leaves the outline.")
        shape_id=f"interior-{index}"
        inner.append(shape_id)
        shape={"id":shape_id,"kind":"outline","closed":closed,"points":(coords-origin).tolist()}
        if edge_connected:
            shape["edgeConnected"]=True
        shapes.append(shape)
    return {"version":1,"unit":"mm","name":spec["name"],"sourceKind":"calibrated-assembled-photo",
            "shapes":shapes,"ownedPieces":[{"outline":"unfolded-piece",
            "marks":marks,"paths":inner}]}


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("observations",type=Path)
    parser.add_argument("output",type=Path)
    args=parser.parse_args()
    try:
        result=solve(json.loads(args.observations.read_text(encoding="utf-8")))
    except EvidenceError as error:
        parser.exit(2,f"{error}\n")
    args.output.write_text(json.dumps(result,indent=2),encoding="utf-8")
