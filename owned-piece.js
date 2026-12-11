"use strict";

function pieceIndex(project, id) {
  return (project.ownedPieces||[]).find(piece=>piece.outline===id);
}

function segmentDistance([ax,ay],[bx,by],x,y) {
  const dx=bx-ax, dy=by-ay, norm=dx*dx+dy*dy;
  const t=norm ? Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/norm)) : 0;
  return Math.hypot(x-ax-t*dx,y-ay-t*dy);
}

function insideWithClearance(points, mark, clearance=0.25) {
  let inside=false, distance=Infinity;
  const {cx:x,cy:y,radius}=mark;
  for(let i=0,j=points.length-1;i<points.length;j=i++){
    const a=points[j], b=points[i];
    if ((a[1]>y)!==(b[1]>y) && x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])inside=!inside;
    distance=Math.min(distance,segmentDistance(a,b,x,y));
  }
  return inside && distance>=radius+clearance;
}

function nearbyMarks(project,id) {
  const outline=project.shapes.find(s=>s.id===id&&s.kind==="outline"&&s.closed);
  if(!outline)return [];
  return project.shapes.filter(mark=>mark.kind==="circle"&&insideWithClearance(outline.points,mark,-mark.radius))
    .map(mark=>mark.id);
}

function sourceOutline(source, outline, rejoin) {
  if(!outline.sourceSegments?.length)return source.shapes.find(shape=>shape.id===outline.id);
  const result=rejoin(source,outline.sourceSegments[0]);
  if(result.sourceSegments.length!==outline.sourceSegments.length ||
     result.sourceSegments.some((id,index)=>id!==outline.sourceSegments[index]))
    throw Error("Joined outline differs from its original segments.");
  return result;
}

function edges(shape) {
  const points=shape.points;
  const count=shape.closed?points.length:points.length-1;
  return Array.from({length:count},(_,i)=>[points[i],points[(i+1)%points.length]]);
}

function crosses([a,b],[c,d]) {
  const side=(p,q,r)=>(q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0]);
  return side(a,b,c)*side(a,b,d)<-1e-12 && side(c,d,a)*side(c,d,b)<-1e-12;
}

function fitsInteriorSlit(outline, points) {
  const clearance=0.25;
  if(!points.every(([cx,cy])=>insideWithClearance(outline.points,{cx,cy,radius:0},clearance)))
    return false;
  const boundary=edges(outline);
  return edges({points,closed:false}).every(segment=>boundary.every(edge=>
    !crosses(segment,edge)&&edge.every(([x,y])=>segmentDistance(...segment,x,y)>=clearance)));
}

function fitsPhotoInteriorPath(outline,path) {
  return path?.kind==="outline"&&typeof path.closed==="boolean"&&
    path.points.length>=(path.closed?3:2)&&
    fitsInteriorSlit(outline,path.closed?[...path.points,path.points[0]]:path.points);
}

function verifyPhotoInteriorPaths(project,outline) {
  const ids=outline?.photoInteriorPathIds;
  if(ids===undefined)return;
  const saved=pieceIndex(project,outline.id)?.paths;
  const source=outline.photoSourceHashes;
  if(outline.kind!=="outline"||outline.closed!==true||outline.origin!=="measured-photo-draft"||
      !Array.isArray(source)||source.length!==1||!Array.isArray(ids)||!ids.length||ids.length>64||
      new Set(ids).size!==ids.length||!Array.isArray(saved)||saved.length!==ids.length||
      ids.some(id=>typeof id!=="string"||!saved.includes(id)))
    throw Error("Cut template on hold. Confirm all recorded interior photo cuts.");
  for(const id of ids){
    const path=project.shapes.find(shape=>shape.id===id);
    if(path?.origin!=="measured-photo-interior"||path.photoSourceHashes?.length!==1||
        path.photoSourceHashes[0]!==source[0]||!fitsPhotoInteriorPath(outline,path))
      throw Error("Cut template on hold. An interior photo cut is missing or outside its part.");
  }
}

function fitsEdgeSlit(outline, points) {
  const [mouth,next]=points;
  const boundary=edges(outline), first=[mouth,next], epsilon=1e-7;
  if(!boundary.some(edge=>segmentDistance(...edge,...mouth)<=epsilon)||
      !fitsInteriorSlit(outline,points.slice(1)))return false;
  const [x,y]=mouth.map((value,index)=>(value+next[index])/2);
  return insideWithClearance(outline.points,{cx:x,cy:y,radius:0},epsilon) &&
    boundary.every(edge=>!crosses(first,edge)&&edge.every(vertex=>
      Math.hypot(vertex[0]-mouth[0],vertex[1]-mouth[1])<=epsilon||
      segmentDistance(...first,...vertex)>epsilon));
}

function interiorPaths(project, outline, bounds) {
  if(!outline?.closed)return [];
  const frame=bounds(outline.points), boundary=edges(outline);
  const excluded=new Set([outline.id,...(outline.sourceSegments||[])]);
  const inside=([cx,cy])=>insideWithClearance(outline.points,{cx,cy,radius:0},1e-6);
  const paths=[];
  for(const path of project.shapes){
    if(path.kind!=="outline"||excluded.has(path.id)||path.sourceSegments?.length)continue;
    const box=bounds(path.points);
    if(box.x>=frame.x+frame.width||box.y>=frame.y+frame.height||
       box.x+box.width<=frame.x||box.y+box.height<=frame.y)continue;
    const vertices=path.points.map(inside);
    const pathEdges=edges(path);
    const crossesBoundary=pathEdges.some(segment=>boundary.some(edge=>crosses(segment,edge)));
    if(vertices.every(Boolean)&&!crossesBoundary){paths.push(path);continue;}
    if(vertices.some(Boolean)||crossesBoundary||pathEdges.some(([a,b])=>inside([(a[0]+b[0])/2,(a[1]+b[1])/2])))
      throw Error("Source path "+path.id+" touches or crosses the selected piece. Resolve it before printing.");
  }
  return paths;
}

function makePiece(project, id, ids, checkTrace) {
  const shapes=new Map(project.shapes.map(shape=>[shape.id,shape]));
  const outline=shapes.get(id);
  if(outline?.kind!=="outline"||!outline.closed)throw Error("Select a closed outline before confirming marks.");
  const points=outline.points;
  const closedWithDuplicate=points[0].every((v,i)=>Math.abs(v-points.at(-1)[i])<1e-8);
  checkTrace(closedWithDuplicate?points.slice(0,-1):points);
  if((project.pairs||[]).some(pair=>pair.pieces.some(piece=>piece.outline===id)))
    throw Error("This outline already belongs to a linked pair.");
  if(new Set(ids).size!==ids.length)throw Error("Remove duplicate marks.");
  const used=new Set((project.ownedPieces||[]).filter(piece=>piece.outline!==id).flatMap(piece=>piece.marks));
  for(const pair of project.pairs||[])for(const piece of pair.pieces)for(const hole of piece.holes)used.add(hole);
  for(const markId of ids){
    const mark=shapes.get(markId);
    if(mark?.kind!=="circle"||!insideWithClearance(points,mark))
      throw Error("Mark "+markId+" does not fit safely inside this outline.");
    if(used.has(markId))throw Error("Mark "+markId+" already belongs to another piece.");
  }
  return {outline:id,marks:[...ids]};
}

function verifyPieceReference(project,reference,piece,outline,marks,tools){
  if(!project.sourceSha256||outline.origin==="measured-photo-draft")return;
  if(!reference||reference.unit!==project.unit||reference.sourceSha256!==project.sourceSha256)
    throw Error("Load the original pattern before printing an imported piece.");
  const sourceShapes=new Map(reference.shapes.map(shape=>[shape.id,shape]));
  const {bounds,rejoin}=tools, base=sourceOutline(reference,outline,rejoin);
  if(base?.kind!=="outline"||!base.closed||base.points.length!==outline.points.length)
    throw Error("The original closed outline could not be matched.");
  const confirmed=new Set(piece.marks);
  for(const id of nearbyMarks({shapes:[base,...reference.shapes.filter(s=>s.kind==="circle")]},base.id)){
    if(!confirmed.has(id))throw Error("Original mark "+id+" has not been confirmed for this piece.");
  }
  const a=bounds(base.points), b=bounds(outline.points);
  const agrees=(x,y,px,py)=>Math.hypot(x-a.x-(px-b.x),y-a.y-(py-b.y))<=0.05;
  if(!base.points.every(([x,y],i)=>agrees(x,y,...outline.points[i])))
    throw Error("Outline no longer matches the original shape.");
  for(const h of marks){
    const old=sourceShapes.get(h.id);
    if(old?.kind!=="circle"||!agrees(old.cx,old.cy,h.cx,h.cy)||Math.abs(old.radius-h.radius)>0.05)
      throw Error("Original mark missing or shifted: "+h.id);
  }
  const paths=interiorPaths(reference,base,bounds);
  const pathIds=new Set(piece.paths||[]);
  if(paths.length!==pathIds.size||paths.some(path=>!pathIds.has(path.id)))
    throw Error("Confirm the original interior paths for this piece before printing.");
  const current=new Map(project.shapes.map(shape=>[shape.id,shape]));
  for(const path of paths){
    const next=current.get(path.id);
    if(next?.kind!=="outline"||next.closed!==path.closed||next.points.length!==path.points.length||
       !path.points.every(([x,y],i)=>agrees(x,y,...next.points[i])))
      throw Error("Original interior path missing or shifted: "+path.id);
  }
}

function requireCutEvidence(project, id) {
  const outline=project.shapes.find(shape=>shape.id===id);
  verifyPhotoInteriorPaths(project,outline);
  if(outline?.photoReliefSlitCenters?.length)
    throw Error("Cut template on hold. Trace the relief slit from its tip to the bare opening in a verified flat view.");
  if(outline?.photoEdgeSuggested === true)
    throw Error("Cut template on hold. The suggested photo outline is for review. Trace the verified edge by hand before cutting.");
  if(outline?.photoPoseHold?.outlineBoundsMm)
    throw Error("Cut template on hold. The compared photo edges exceed or cross the tolerance bound. Review both full cut edges before exporting.");
  if(outline?.photoPoseHold?.holeDiameterDifferenceMm)
    throw Error("Cut template on hold. The measured opening diameters disagree between the two photos. Retake the bare opening with scale beside it.");
  if(outline?.photoPoseHold?.slotRimDifferenceMm)
    throw Error("Cut template on hold. The measured slot rims disagree between the two photos. Retake the bare slot with scale beside it.");
  if(outline?.photoPoseHold?.unmatchedOpeningCenters)
    throw Error("Cut template on hold. Mark matching opening centers in two new flat photos before exporting.");
  if(outline?.photoPoseHold)
    throw Error("Cut template on hold. The calibrated photo views disagree. Replace this trace with a flat capture checked against another view.");
  if(outline?.photoRulerHold){
    const scale=outline.photoRulerHold.referenceKind==="printed-reference"?"printed reference":"grid";
    throw Error("Cut template on hold. The independent ruler disagrees with the "+scale+". Replace this trace with a verified flat capture.");
  }
  const cards=[outline?.photoReference,...(outline?.photoJoin?.cardChecks||[])];
  if(cards.some(card=>card && !card.printedSpansMm))
    throw Error("Cut template on hold. Measure both printed check lines in millimetres and retrace.");
  const grids=[outline?.photoGrid,...(outline?.photoJoin?.gridChecks||[])];
  if(grids.some(grid=>grid?.unbracketedPoints||grid?.gridGapSamples))
    throw Error("Cut template on hold. Part of the trace lacks nearby measured grid points. Retake the photo with scale marks beside the edge.");
  if(grids.some(grid=>grid?.heldOutMaxMm>.45))
    throw Error("Cut template on hold. A held-back grid point differs by more than 0.45 mm. Recalibrate the photo before cutting.");
  const part=project.assemblyEvidence?.pieces.find(piece=>piece.outline===id && piece.cutHold);
  if(part)throw Error("Cut template on hold for "+part.name+". "+part.cutHold);
}

function checkedPiece(project, reference, id, tools) {
  requireCutEvidence(project,id);
  if(project.sourceKind==="finished-product-hypothesis")
    throw Error("Use measured flat geometry before printing a finished-photo hypothesis.");
  const entry=pieceIndex(project,id);
  if(!entry)throw Error("Confirm the piece and its marks before printing.");
  const piece=makePiece(project,id,entry.marks,tools.checkTrace);
  piece.paths=entry.paths||[];
  const shape=project.shapes.find(s=>s.id===piece.outline);
  const unresolved=(shape.photoCenters||[]).filter(center=>center.mark===null||!piece.marks.includes(center.mark));
  if(unresolved.length)throw Error("Record and confirm the measured diameters of all numbered photo holes before printing.");
  const marks=piece.marks.map(key=>project.shapes.find(s=>s.id===key));
  verifyPieceReference(project,reference,piece,shape,marks,tools);
  const paths=piece.paths.map(key=>project.shapes.find(s=>s.id===key));
  if(paths.some(path=>path?.kind!=="outline"))throw Error("A confirmed interior path is missing.");
  const otherPaths=new Set((project.ownedPieces||[]).filter(item=>item.outline!==id)
    .flatMap(item=>[item.outline,...(item.paths||[])]));
  if(otherPaths.has(id)||paths.some(path=>otherPaths.has(path.id)))
    throw Error("An interior path belongs to more than one confirmed piece.");
  return {shape,marks,paths};
}

function photoDraftShape(shape) {
  return Boolean(shape && (shape.origin === "measured-photo-draft" ||
    shape.origin === "projected-photo-draft" || /^trace-/.test(shape.id) ||
    shape.photoSourceHashes || shape.photoTraceMeasurement || shape.photoCenters));
}

function photoDraftSource(project) {
  return project.sourceKind === "calibrated-assembled-photo" ||
    project.sourceKind === "finished-product-hypothesis";
}

function printPiece(project, reference, id, paper, tools) {
  const item=checkedPiece(project,reference,id,tools);
  return printLayout([item],paper,tools,photoDraftSource(project)||photoDraftShape(item.shape));
}

function printConfirmedPieces(project,reference,paper,tools) {
  const pieces=project.ownedPieces||[];
  if(!pieces.length)throw Error("Confirm at least one piece before printing.");
  if(new Set(pieces.map(piece=>piece.outline)).size!==pieces.length)
    throw Error("Remove duplicate piece assignments before printing.");
  const items=pieces.map(piece=>checkedPiece(project,reference,piece.outline,tools));
  const segments=items.flatMap(({shape,paths})=>[...(shape.sourceSegments||[shape.id]),...paths.map(path=>path.id)]);
  if(new Set(segments).size!==segments.length)
    throw Error("Some confirmed pieces share original segments. Remove the duplicate before printing.");
  return printLayout(items,paper,tools,
    photoDraftSource(project)||items.some(item=>photoDraftShape(item.shape)));
}

function printLayout(items,paper,tools,photoDraft=false) {
  const parts=items.map(({shape,marks,paths=[],label,bottomAligned},index)=>
    tilePageSet(shape,marks,paths,paper,tools,index+1,label,bottomAligned,photoDraft));
  const count=parts.reduce((sum,part)=>sum+part.rows*part.columns,0);
  if(count>100)throw Error("This print job exceeds the 100-sheet limit.");
  const width=paper==="A4"?186:191.9;
  const title=photoDraft?"Photo draft for inspection only":"Leather workbench paper template";
  const html='<!doctype html><meta charset="utf-8"><title>'+title+'</title><style>@page{size:'+paper+';margin:12mm}body{margin:0;font:10pt system-ui}section{position:relative;break-after:page;width:'+width+'mm}section:last-child{break-after:auto}header{height:8mm;line-height:3.7mm}header small{display:block;font-size:8pt}svg{display:block;overflow:hidden}svg.tile{outline:1px solid #ddd}.vertical-check{position:absolute;top:8mm;right:0}path,circle{fill:none;stroke:#111;stroke-width:.22}.registration{stroke:#777;stroke-width:.15;stroke-dasharray:2 2}text{font:3px system-ui}@media screen{section{margin:12mm auto}body{background:#eee}section{background:white}}</style>'+
    parts.map(part=>part.pages).join("");
  return {html,photoDraft,rows:parts[0].rows,columns:parts[0].columns,pages:count,pieces:items.length,
    marks:items.reduce((sum,item)=>sum+item.marks.length,0),
    interiorPaths:items.reduce((sum,item)=>sum+(item.paths?.length||0),0)};
}

function tilePageSet(shape,marks,paths,paper,tools,partNumber,label,bottomAligned,photoDraft){
  const size=paper==="A4"?[210,297]:[215.9,279.4];
  const pageWidth=size[0]-33, pageHeight=size[1]-24, usableHeight=pageHeight-19, overlap=10;
  const box=tools.bounds(shape.points), fullWidth=box.width+10, fullHeight=box.height+10;
  const tileCount=(extent,capacity)=>Math.max(1,Math.ceil((extent-capacity)/(capacity-overlap))+1);
  const columns=tileCount(fullWidth,pageWidth), rows=tileCount(fullHeight,usableHeight);
  if(rows*columns>100)throw Error("This footprint exceeds the 100-sheet print limit.");
  const cut=tools.pathData(shape.points.map(([x,y])=>[x-box.x+5,y-box.y+5]),true);
  const interior=paths.map(path=>'<path class="interior-path"'+
    (path.edgeConnected?' data-edge-connected="true"':'')+' d="'+
    tools.pathData(path.points.map(([x,y])=>[x-box.x+5,y-box.y+5]),path.closed)+'"/>').join("");
  const circles=marks.map(h=>'<circle cx="'+(h.cx-box.x+5).toFixed(4)+'" cy="'+(h.cy-box.y+5).toFixed(4)+'" r="'+h.radius+'"/>').join("");
  let pages="";
  for(let row=0;row<rows;row++)for(let col=0;col<columns;col++){
    const x=col*(pageWidth-overlap),y=row*(usableHeight-overlap);
    const name=(label||shape.sourceSegments?.[0]||shape.id).slice(0,44)
      .replace(/[&<>]/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;"})[ch]);
    const part=label?name:"Piece "+partNumber+" ("+name+")";
    const caption=(photoDraft?"PHOTO DRAFT — DO NOT CUT | ":"")+part+" | Row "+(row+1)+"/"+rows+", column "+(col+1)+"/"+columns+
      (photoDraft?"":" | Actual size")+(rows>1||columns>1||!bottomAligned?" | Overlap 10 mm":"")+
      (bottomAligned?" | Align bottom edges":"")+
      "<small>Print at 100% without fit or scaling. Measure both printed bars at 100 mm.</small>";
    const registration= (col>0?'<path d="M5 0 v'+usableHeight+'" class="registration"/>':'')+
      (col<columns-1?'<path d="M'+(pageWidth-5)+' 0 v'+usableHeight+'" class="registration"/>':'')+
      (row>0?'<path d="M0 5 h'+pageWidth+'" class="registration"/>':'')+
      (row<rows-1?'<path d="M0 '+(usableHeight-5)+' h'+pageWidth+'" class="registration"/>':'');
    pages+='<section data-origin="'+x+','+y+'"><header>'+caption+'</header><svg class="tile" width="'+pageWidth+'mm" height="'+usableHeight+'mm" viewBox="0 0 '+pageWidth+' '+usableHeight+'"><g transform="translate('+(-x)+' '+(-y)+')"><path d="'+cut+'"/>'+interior+circles+'</g>'+registration+'</svg><svg width="110mm" height="7mm" viewBox="0 0 110 7"><path d="M2 2 h100 m0 -1 v2 M2 1 v2"/><text x="2" y="6">100 mm check</text></svg><svg class="vertical-check" width="8mm" height="112mm" viewBox="0 0 8 112"><path d="M4 2 v100 m-1 0 h2 M3 2 h2"/><text x="0" y="107">100</text><text x="0" y="111">mm</text></svg></section>';
  }
  return {pages,rows,columns};
}

if(typeof module!=="undefined")module.exports={pieceIndex,makePiece,printPiece,nearbyMarks,printLayout,printConfirmedPieces,interiorPaths,sourceOutline,insideWithClearance,fitsInteriorSlit,fitsEdgeSlit,fitsPhotoInteriorPath,verifyPhotoInteriorPaths,requireCutEvidence,photoDraftShape,photoDraftSource};
