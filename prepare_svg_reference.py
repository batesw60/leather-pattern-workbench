"""Prepare a single, explicitly selected SVG cut layer as known-pattern evidence."""

import argparse
from hashlib import sha256
import json
import math
from pathlib import Path
import re

from defusedxml import ElementTree as XML
from fontTools.pens.recordingPen import RecordingPen
from fontTools.svgLib.path import parse_path
from shapely.geometry import LineString, Point, Polygon


NS = '{http://www.w3.org/2000/svg}'
LENGTH = re.compile(r'([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(mm|cm|in|pt)')
UNIT_MM = {'mm':1, 'cm':10, 'in':25.4, 'pt':25.4/72}
MAX_CURVE_ERROR_MM = .02


def length_mm(value):
    match = LENGTH.fullmatch(value.strip())
    if match is None:
        raise ValueError('The SVG must declare physical width and height in mm, cm, inches or points.')
    number,unit = match.groups()
    size = float(number)*UNIT_MM[unit]
    if not math.isfinite(size) or size <= 0:
        raise ValueError('Physical dimensions must be positive and finite.')
    return size


def page_scale(root):
    width,height = [length_mm(root.get(key,'')) for key in ('width','height')]
    values = [float(item) for item in re.split(r'[\s,]+',root.get('viewBox','').strip()) if item]
    if len(values)!=4 or not all(map(math.isfinite,values)) or min(values[2:])<=0:
        raise ValueError('An explicit finite SVG viewBox is required.')
    scale = width/values[2]
    if not math.isclose(scale,height/values[3],rel_tol=1e-6):
        raise ValueError('SVG width and height imply different scales across the two axes.')
    return values[:2],scale


def coordinate_pairs(text):
    values = [float(x) for x in re.split(r'[\s,]+',text.strip()) if x]
    if len(values)%2 or not all(map(math.isfinite,values)):
        raise ValueError('Invalid planar coordinates in cut path.')
    return list(zip(values[::2],values[1::2]))


def flatten(points, output, remaining=16):
    start,end = points[0],points[-1]
    chord = LineString([start,end]) if start!=end else Point(start)
    if max(chord.distance(Point(coord)) for coord in points[1:-1])<=MAX_CURVE_ERROR_MM:
        output.append(end)
        return
    if not remaining:
        raise ValueError('A cut curve could not be flattened within the reference tolerance.')
    level = list(points)
    left,right = [level[0]],[level[-1]]
    while len(level)>1:
        level = [((a[0]+b[0])/2,(a[1]+b[1])/2) for a,b in zip(level,level[1:])]
        left.append(level[0]); right.append(level[-1])
    flatten(left,output,remaining-1)
    flatten(right[::-1],output,remaining-1)


def paths_from_d(data, point):
    # Keep elliptical arcs explicit until a mathematically bounded arc sampler
    # is available. Some SVG libraries silently approximate them with cubics.
    if re.search('[Aa]',data):
        raise ValueError('Elliptical SVG path commands require an independently checked conversion.')
    pen = RecordingPen()
    parse_path(data,pen)
    current = []
    segments = []
    for command,coords in pen.value:
        if command=='moveTo':
            current = [point(coords[0])]
        elif command=='lineTo':
            current.append(point(coords[0]))
        elif command in ('curveTo','qCurveTo'):
            flatten([current[-1],*(point(v) for v in coords)],current)
        elif command in ('closePath','endPath'):
            segments.append((current,command=='closePath'))
        else:
            raise ValueError(f'Unsupported cut-path command {command}.')
    return segments


def selected_group(root, group_id):
    parents = {child:parent for parent in root.iter() for child in parent}
    found = [node for node in root.iter() if node.get('id')==group_id]
    if len(found)!=1 or found[0].tag!=NS+'g':
        raise ValueError('Select one unique SVG group using its exact ID.')
    group = found[0]
    ancestors = []
    parent = parents.get(group)
    while parent is not None:
        if parent.tag not in (NS+'svg',NS+'g'):
            raise ValueError('The selected cut group must be part of the SVG drawing.')
        ancestors.append(parent)
        parent = parents.get(parent)
    special = {'transform','clip-path','mask','filter','visibility','display'}
    for node in [*ancestors,*group.iter()]:
        if special.intersection(node.attrib) or re.search(
                r'(?:display|visibility|clip-path|mask|transform)\s*:',node.get('style',''),re.I):
            raise ValueError('A transform, clipping or visibility setting requires a checked conversion.')
    for style in root.iter(NS+'style'):
        if re.search(r'(?:display|visibility|clip-path|mask|transform)\s*:',style.text or '',re.I):
            raise ValueError('Visibility or transforms in the SVG stylesheet require a checked conversion.')
    return group


def prepare(source, group_id):
    data = source.read_bytes()
    root = XML.fromstring(data,forbid_dtd=True)
    if root.tag!=NS+'svg':
        raise ValueError('Expected an SVG document.')
    group = selected_group(root,group_id)
    origin,scale = page_scale(root)

    def point(coords):
        x,y = ((float(c)-o)*scale for c,o in zip(coords,origin))
        if not math.isfinite(x) or not math.isfinite(y):
            raise ValueError('Cut coordinates must be finite.')
        return x,y

    circles = []
    paths = []
    for element in group.iter():
        tag = element.tag
        if tag in (NS+'g',NS+'title',NS+'desc'):
            continue
        if tag==NS+'circle':
            x,y = point((element.get('cx','0'),element.get('cy','0')))
            radius = float(element.get('r','0'))*scale
            if not math.isfinite(radius) or radius <= 0:
                raise ValueError('Round cuts need positive radii.')
            circles.append([x,y,radius])
        elif tag in (NS+'polyline',NS+'polygon'):
            paths.append(([point(xy) for xy in coordinate_pairs(element.get('points',''))],tag==NS+'polygon'))
        elif tag==NS+'line':
            paths.append(([point((element.get(f'x{i}','0'),element.get(f'y{i}','0'))) for i in (1,2)],False))
        elif tag==NS+'rect':
            x,y,w,h = [float(element.get(k,'0')) for k in ('x','y','width','height')]
            if min(w,h)<=0 or 'rx' in element.attrib or 'ry' in element.attrib:
                raise ValueError('Use a checked path for a rounded or degenerate rectangle.')
            paths.append(([point(xy) for xy in ((x,y),(x+w,y),(x+w,y+h),(x,y+h))],True))
        elif tag==NS+'path':
            paths.extend(paths_from_d(element.get('d',''),point))
        else:
            raise ValueError(f'Unexpected element in the cut group: {tag.split("}")[-1]}.')

    cleaned = []
    for run,closed in paths:
        points = [xy for i,xy in enumerate(run) if i==0 or xy!=run[i-1]]
        if len(points)>1 and points[0]==points[-1]:
            if not closed:
                raise ValueError('An open cut path returns to its start without declaring closure.')
            points.pop()
        if len(points)<(3 if closed else 2):
            raise ValueError('Degenerate geometry in the selected cut group.')
        shape = Polygon(points) if closed else LineString(points)
        if not shape.is_valid or not shape.is_simple:
            raise ValueError('Self-intersecting or invalid geometry in the cut group.')
        cleaned.append((points,closed,shape))
    candidates = [item for item in cleaned if item[1]]
    if not candidates:
        raise ValueError('The selected group must have one closed outer profile.')
    outside = max(candidates,key=lambda item:item[2].area)
    boundary = outside[2]
    inside = [item for item in cleaned if item is not outside]
    if any(not boundary.contains(item[2]) or item[2].intersects(boundary.boundary) for item in inside):
        raise ValueError('The selected group has another exterior piece or a touching cut. Select one complete piece.')
    for x,y,r in circles:
        center = Point(x,y)
        if not boundary.contains(center) or boundary.boundary.distance(center)<=r:
            raise ValueError('A circular cut is outside or touches the outer profile.')
    if not math.isfinite(boundary.area) or boundary.area<=1:
        raise ValueError('The outer profile is too small for the common grade.')

    raw_hash = sha256(data).hexdigest()
    selected_hash = sha256(json.dumps([raw_hash,group_id,MAX_CURVE_ERROR_MM],ensure_ascii=True).encode()).hexdigest()
    reference = {'unit':'mm','outline_mm':outside[0],'holes_mm':circles,
                 'interior_paths_mm':[{'points':item[0],'closed':item[1]} for item in inside],
                 'source_sha256':raw_hash, 'svg_cut_group_id':group_id, 'selected_source_sha256':selected_hash,
                 'source_mm_per_viewbox_unit':scale, 'curve_flatness_mm':MAX_CURVE_ERROR_MM}
    shapes = [{'id':f'path-{i}','kind':'outline','layer':group_id,'points':item[0],'closed':item[1]}
              for i,item in enumerate([outside,*inside],1)]
    shapes.extend({'id':f'hole-{i}','kind':'circle','layer':group_id,'cx':x,'cy':y,'radius':r}
                  for i,(x,y,r) in enumerate(circles,1))
    workbench = {'version':1,'unit':'mm','name':source.name,'shapes':shapes,
                 'sourceSha256':selected_hash, 'sourceSvgSha256':raw_hash, 'svgCutGroupId':group_id}
    return reference,workbench


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path)
    parser.add_argument('--cut-group',required=True)
    parser.add_argument('--reference',type=Path,required=True)
    parser.add_argument('--workbench',type=Path)
    args = parser.parse_args()
    try:
        reference,workbench = prepare(args.source,args.cut_group)
        targets = [args.reference,*([args.workbench] if args.workbench else [])]
        if len({path.resolve() for path in targets}) != len(targets) or any(path.exists() for path in targets):
            raise ValueError('Choose distinct new output files for the prepared references.')
        with args.reference.open('x',encoding='utf-8') as out:
            out.write(json.dumps(reference,indent=2)+'\n')
        if args.workbench:
            with args.workbench.open('x',encoding='utf-8') as out:
                out.write(json.dumps(workbench,indent=2)+'\n')
        print(sha256(args.reference.read_bytes()).hexdigest())
    except ValueError as error:
        parser.exit(2,f'{error}\n')


if __name__=='__main__':
    main()
