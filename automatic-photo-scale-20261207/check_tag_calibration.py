"""Check automatic marker-based scale using independent held controls."""

import argparse
import hashlib
import itertools
import json
from pathlib import Path

import cv2
import numpy as np


ROOT = Path(__file__).resolve().parent
WIDTH, HEIGHT, SIDE = 215.9, 279.4, 17.0
FIT, HELD = (12, 97, 183, 276), (345, 411)
BOARD = dict(zip(FIT+HELD, ((22,30), (193.9,30), (193.9,249.4), (22,249.4),
                           (107.95,30), (107.95,249.4))))
A3_WIDTH, A3_HEIGHT = 297, 420
A3_FIT, A3_HELD = (28, 125, 212, 307), (369, 464)
A3_BOARD = dict(zip(A3_FIT+A3_HELD, ((22,30), (275,30), (275,390), (22,390),
                                    (148.5,30), (148.5,390))))
LAYOUTS = {tuple(sorted(BOARD)): (BOARD, FIT, HELD),
           tuple(sorted(A3_BOARD)): (A3_BOARD, A3_FIT, A3_HELD)}
DICT = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_APRILTAG_36h11)
LIMIT = .45


def corners(tag, board=BOARD):
    return np.array(board[tag])+(SIDE/2)*np.array([[-1,-1], [1,-1], [1,1], [-1,1]])


def project(points, matrix):
    points = np.array(points, dtype=float)
    return cv2.perspectiveTransform(points.reshape(-1,1,2), matrix).reshape(points.shape)


def calibrate(image, rulers, outline):
    params = cv2.aruco.DetectorParameters()
    params.cornerRefinementMethod = cv2.aruco.CORNER_REFINE_SUBPIX
    readings, ids, _ = cv2.aruco.ArucoDetector(DICT, params).detectMarkers(image)
    tags = [] if ids is None else ids.flatten().tolist()
    layout = LAYOUTS.get(tuple(sorted(tags)))
    if layout is None:
        raise ValueError("expected markers are missing, repeated or different")
    board, fit_tags, held_tags = layout
    readings = dict(zip(tags, (r.reshape(4,2) for r in readings), strict=True))
    training = np.concatenate([readings[i] for i in fit_tags])
    nominal = np.concatenate([corners(i, board) for i in fit_tags])
    matrix, _ = cv2.findHomography(training, nominal, 0)
    if matrix is None:
        raise ValueError("usable scale plane could not be fitted")
    held = np.concatenate([readings[i] for i in held_tags])
    destination = np.concatenate([corners(i, board) for i in held_tags])
    held_max = float(np.linalg.norm(project(held, matrix)-destination, axis=1).max())
    fit_max = float(np.linalg.norm(project(training, matrix)-nominal, axis=1).max())
    if max(held_max, fit_max) > LIMIT:
        raise ValueError("marker plane exceeds tolerance")
    hull = cv2.convexHull(training.astype("float32"))
    if any(cv2.pointPolygonTest(hull, tuple(p), False) < 0 for p in outline):
        raise ValueError("cut extends beyond marker coverage")
    if not rulers or len(rulers) != 2:
        raise ValueError("measure two separate ruler spans at leather face height")
    if any(cv2.pointPolygonTest(hull, tuple(point), False) < 0 for span,_ in rulers for point in span):
        raise ValueError("ruler marks fall beyond marker coverage")
    mapped = [project(points, matrix) for points,_ in rulers]
    axes = [b-a for a,b in mapped]
    lengths = [np.linalg.norm(d) for d in axes]
    if min(lengths) < 40 or abs(np.dot(*axes))/np.prod(lengths) > .25:
        raise ValueError("use two long and approximately perpendicular ruler spans")
    ruler_error = [float(abs(length-ruler[1])) for length,ruler in zip(lengths,rulers,strict=True)]
    if max(ruler_error) > LIMIT:
        raise ValueError("independent ruler disagrees with marker plane")
    return matrix, {"heldMarkerCornerMaxMm": held_max, "fitMarkerCornerMaxMm": fit_max,
                    "independentRulerErrorMm": ruler_error}


def raster(ppm, replacements=None, shift_held=False):
    a = np.full((round(HEIGHT*ppm),round(WIDTH*ppm)),247,np.uint8)
    for tag in BOARD:
        code = (replacements or {}).get(tag,tag)
        if code is None:
            continue
        x,y = np.rint(corners(tag)[0]*ppm).astype(int)
        if shift_held and tag == HELD[0]:
            x += 2*ppm
        side = round(SIDE*ppm)
        a[y:y+side,x:x+side] = cv2.aruco.generateImageMarker(DICT,code,side)
    return a


def write_card(filename, paper, width, height, board):
    html = [
        '<!doctype html><html lang="en"><meta charset="utf-8"><title>Leather photo scale card</title>',
        f'<style>@page{{size:{paper};margin:0}}body{{margin:0}}svg{{width:{width}mm;height:{height}mm;display:block}}</style>',
        f'<svg viewBox="0 0 {width} {height}" xmlns="http://www.w3.org/2000/svg" font-family="sans-serif">',
        '<text x="15" y="13" font-size="5">Leather photo scale card</text>',
        '<text x="15" y="50" font-size="3.7">Print at actual size. Keep all six markers visible.</text>',
        '<text x="15" y="57" font-size="3.7">Place two measured ruler spans beside the leather at face height.</text>',
        f'<text x="15" y="{int(height)-9}" font-size="3.7">Keep the entire leather piece inside the corner markers.</text>',
    ]
    step = SIDE/8
    for tag in board:
        glyph = cv2.aruco.generateImageMarker(DICT,tag,8)
        x,y = corners(tag, board)[0]
        for row,col in np.argwhere(glyph == 0):
            html.append(f'<rect x="{x+col*step}" y="{y+row*step}" width="{step}" height="{step}"/>')
    (ROOT/filename).write_text("\n".join([*html,"</svg></html>"])+"\n",encoding="utf-8")


def main():
    write_card("print-scale-card.html", "letter", WIDTH, HEIGHT, BOARD)
    write_card("print-scale-card-a3.html", "A3", A3_WIDTH, A3_HEIGHT, A3_BOARD)
    ppm = 8
    paper = raster(ppm)
    height,width = paper.shape
    source = np.float32([[0,0],[width-1,0],[width-1,height-1],[0,height-1]])
    poses = [
        [[108,62],[1008,73],[1000,1162],[99,1152]],
        [[179,95],[970,173],[1050,1087],[123,1201]],
        [[215,195],[958,50],[1020,1095],[66,1118]],
    ]
    ruler_layout = [([[48,99],[133,99]],85), ([[165,128],[165,207]],79)]
    probes = np.array(list(itertools.product([47,72,97,122,147,172],[68,96,124,152,180,208])))
    cuts = np.array([[51,80],[162,80],[162,210],[51,210]])
    cases = []
    for pose in poses:
        camera = cv2.getPerspectiveTransform(source,np.float32(pose))
        image = cv2.warpPerspective(paper,camera,(1150,1260),borderValue=185)
        rulers = [(project(np.array(p)*ppm,camera),length) for p,length in ruler_layout]
        outline = project(cuts*ppm,camera)
        correction,metrics = calibrate(image,rulers,outline)
        checks = project(project(probes*ppm,camera),correction)
        worst = float(np.linalg.norm(checks-probes,axis=1).max())
        assert worst <= LIMIT
        cases.append({**metrics,"untouchedProbeCount":len(probes),"interiorProbeMaxMm":worst})

    refusals = {}

    def reject(label, fn, expected):
        try:
            fn()
        except ValueError as exc:
            assert expected in str(exc)
            refusals[label] = str(exc)
        else:
            raise AssertionError(f"{label} passed")

    def alternate(photo):
        return cv2.warpPerspective(photo,camera,(1150,1260),borderValue=185)

    for label,override in (("missing held marker",{411:None}), ("duplicated marker",{411:345}),
                           ("wrong marker",{411:499})):
        reject(label,lambda: calibrate(alternate(raster(ppm,override)),rulers,outline),"missing, repeated or different")
    reject("moved held marker",lambda: calibrate(alternate(raster(ppm,shift_held=True)),rulers,outline),"plane exceeds")
    reject("missing independent ruler",lambda: calibrate(image,None,outline),"two separate ruler")
    reject("incorrect ruler",lambda: calibrate(image,[rulers[0],(rulers[1][0],81)],outline),"ruler disagrees")
    off_target = project(np.array([[3,89],[146,89],[146,190],[3,190]])*ppm,camera)
    reject("cut outside marker coverage",lambda: calibrate(image,rulers,off_target),"beyond")
    report = {"status":"PASS_CONTROLLED_TAG_SCALE","opencvVersion":cv2.__version__,
              "physicalPrintOrCameraVerified":False,"cases":cases,"refusals":refusals}
    (ROOT/"TAG-SCALE-TEST.json").write_text(json.dumps(report,indent=2)+"\n",encoding="utf-8")
    print(json.dumps(report,indent=2))


def inspect_capture(image_path, measurements_path):
    return inspect_capture_bytes(image_path.read_bytes(), json.loads(measurements_path.read_bytes()))


def inspect_capture_bytes(raw, check):
    source_hash = hashlib.sha256(raw).hexdigest()
    if check["imageSha256"] != source_hash:
        raise ValueError("the ruler and coverage observations belong to another image")
    image = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    if image is None:
        raise ValueError("capture is not a readable image")
    outline = np.array(check["outlinePx"], dtype=float)
    rulers = [(np.array(row["pointsPx"], dtype=float), float(row["measuredMm"]))
              for row in check["rulerSpans"]]
    if outline.ndim != 2 or outline.shape[1] != 2 or len(outline) < 3:
        raise ValueError("supply the complete visible outline")
    for points,_ in rulers:
        if points.shape != (2,2):
            raise ValueError("mark both ends of each ruler span")
    for points in [outline, *(points for points,_ in rulers)]:
        if not np.isfinite(points).all() or (points < 0).any() or (
            points >= np.array(image.shape[::-1])
        ).any():
            raise ValueError("observed coordinates fall outside the capture")
    if any(not np.isfinite(value) or value <= 0 for _,value in rulers):
        raise ValueError("ruler distances must be finite positive millimetres")
    correction, metrics = calibrate(image, rulers, outline)
    return {"status":"CALIBRATION_CHECKS_PASSED","imageSha256":source_hash,
            "cameraPixelToCardMm":correction.tolist(),"metrics":metrics,
            "operatorMustConfirmLeatherPlane":True,"cutTemplateVerified":False}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", type=Path)
    parser.add_argument("--measurements", type=Path)
    args = parser.parse_args()
    if args.image is None and args.measurements is None:
        main()
    elif args.image and args.measurements:
        try:
            print(json.dumps(inspect_capture(args.image, args.measurements),indent=2))
        except (ValueError, KeyError, TypeError, OSError) as exc:
            parser.exit(2,f"Calibration held: {exc}\n")
    else:
        parser.error("provide both --image and --measurements")
