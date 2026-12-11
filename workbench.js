"use strict";
const clone = value => JSON.parse(JSON.stringify(value));
const finite = Number.isFinite;
const photoPoseTolerance = .45;
const photoDiameterTolerance = .50;
const number = "(\\d+(?:\\.\\d+)?)";
const seam = typeof module !== "undefined" ? require("./paired-seam.js") : {pairFor,proposePairResize,validPairs,draftSleeve,checkPairAgainstReference,generatedSleeveForPrint};
const photoScale = typeof module !== "undefined" ? require("./photo-scale.js") :
  {projectiveScale,projectiveBetween,checkPhotoCard,validPrintSpans,photoCardSize,localMmPerPixel,PHOTO_CARD_WIDTH_MM,PHOTO_CARD_HEIGHT_MM};
const perspective = photoScale.projectiveScale;
const joined = typeof module !== "undefined" ? require("./join-outline.js").joinOutline : joinOutline;
const owned = typeof module !== "undefined" ? require("./owned-piece.js") : {pieceIndex,makePiece,printPiece,nearbyMarks,printLayout,printConfirmedPieces,interiorPaths,sourceOutline,insideWithClearance,fitsInteriorSlit,fitsEdgeSlit,fitsPhotoInteriorPath,verifyPhotoInteriorPaths,requireCutEvidence,photoDraftShape,photoDraftSource};

function bounds(points) {
  let left=Infinity, top=Infinity, right=-Infinity, bottom=-Infinity;
  for(const [x,y] of points){
    left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y);
  }
  return {x:left,y:top,width:right-left,height:bottom-top};
}

const turn=([x,y],[u,v],[a,b])=>(u-x)*(b-y)-(v-y)*(a-x);
function convexHull(points){
  const sorted=[...points].sort(([x,y],[u,v])=>x-u||y-v);
  function half(order){
    const hull=[];
    for(const point of order){
      while(hull.length>=2&&turn(hull.at(-2),hull.at(-1),point)<=0)hull.pop();
      hull.push(point);
    }
    return hull.slice(0,-1);
  }
  return half(sorted).concat(half(sorted.toReversed()));
}

function dimensionText({width,height}, approximate) {
  const digits=approximate?1:2;
  return (approximate?"Approx. ":"")+width.toFixed(digits)+" × "+height.toFixed(digits)+" mm";
}

function checkTrace(points,closed=true){
  const epsilon=1e-8;
  if(points.some(p=>p.length!==2||!p.every(finite)))throw Error("Trace points must be finite.");
  const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  const on=(a,b,p)=>Math.abs(cross(a,b,p))<epsilon &&
    p.every((v,k)=>v>=Math.min(a[k],b[k])-epsilon&&v<=Math.max(a[k],b[k])+epsilon);
  function hits(a,b,c,d){
    if(on(a,b,c)||on(a,b,d)||on(c,d,a)||on(c,d,b))return true;
    return cross(a,b,c)*cross(a,b,d)<0 && cross(c,d,a)*cross(c,d,b)<0;
  }
  let area=0;
  const edgeCount=closed?points.length:points.length-1;
  for(let i=0;i<edgeCount;i++){
    const a=points[i], b=points[(i+1)%points.length];
    if(Math.hypot(a[0]-b[0],a[1]-b[1])<epsilon)throw Error("Remove the duplicate trace point.");
    const previous=points[(i+points.length-1)%points.length];
    if((closed||i>0)&&(on(previous,a,b)||on(a,b,previous)))throw Error("The trace doubles back on itself.");
    area+=a[0]*b[1]-a[1]*b[0];
    for(let j=i+2;j<edgeCount;j++){
      if(closed&&i===0&&j===edgeCount-1)continue;
      if(hits(a,b,points[j],points[(j+1)%points.length]))throw Error("The trace crosses or touches itself.");
    }
  }
  if(closed&&Math.abs(area)<epsilon)throw Error("Trace an outline with nonzero area.");
}

function foldPhotoPreview(outline, clicks){
  const extent=bounds(outline);
  const tolerance=Math.max(1,Math.min(extent.width,extent.height)*.025);
  function snap([x,y]){
    let nearest, distance=Infinity;
    for(const [i,[ax,ay]] of outline.entries()){
      const [bx,by]=outline[(i+1)%outline.length];
      const dx=bx-ax,dy=by-ay;
      const denominator=dx*dx+dy*dy;
      if(!denominator)continue;
      const position=Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/denominator));
      const point=[ax+position*dx,ay+position*dy];
      const error=Math.hypot(x-point[0],y-point[1]);
      if(error<distance){distance=error;nearest=point;}
    }
    if(distance>tolerance)throw Error("Mark each end of the fold directly on the visible outline.");
    return nearest;
  }
  const axis=clicks.map(snap);
  const [[ax,ay],[bx,by]]=axis;
  const length=Math.hypot(bx-ax,by-ay);
  if(length<tolerance*3)throw Error("Choose two distinct ends of the fold.");
  const nx=(ay-by)/length,ny=(bx-ax)/length;
  const distances=outline.map(([x,y])=>(x-ax)*nx+(y-ay)*ny);
  if(Math.min(...distances)<-tolerance&&Math.max(...distances)>tolerance)
    throw Error("The fold crosses the visible face. Mark the edge where the front turns into the back.");
  const reflected=outline.map(([x,y],i)=>[x-2*distances[i]*nx,y-2*distances[i]*ny]);
  return {axis,reflected};
}

function calibratedTrace(points, marks, distance, height, open = false, grid = null) {
  const minimum=open?2:3;
  if((grid||marks.length===4) && points.length>=minimum){
    if(!open)checkTrace(points);
    const transform=grid?.map??perspective(marks,distance,height);
    const mapped=points.map(transform), b=bounds(mapped);
    if((open?Math.max(b.width,b.height)<=0:b.width<=0||b.height<=0)||b.width>2000||b.height>2000)
      throw Error("The corrected outline falls outside this pilot's size range.");
    const map=point=>{const [x,y]=transform(point);return [x-b.x,y-b.y];};
    return {points:points.map(map),map};
  }
  if (marks.length !== 2 || points.length < minimum || !finite(distance) || distance <= 0)
    throw Error(open?"Mark the scale and trace the visible cut edge.":"Mark two scale points and trace at least three vertices.");
  if(!open)checkTrace(points);
  const pixels = Math.hypot(marks[1][0]-marks[0][0], marks[1][1]-marks[0][1]);
  if (pixels < 1) throw Error("Choose scale points farther apart.");
  const b = bounds(points), scale = distance / pixels;
  if (!open&&(b.width <= 0 || b.height <= 0)) throw Error("Trace a two-dimensional outline.");
  if(b.width*scale>2000||b.height*scale>2000)throw Error("The calibrated outline exceeds 2,000 mm.");
  const map=([x,y])=>[(x-b.x)*scale,(y-b.y)*scale];
  return {points:points.map(map),map};
}

function readPhotoGrid(packet, width, height) {
  const numberPair = point => Array.isArray(point) && point.length === 2 && point.every(finite);
  const inPhoto = point => numberPair(point) && point[0] >= 0 && point[0] <= width &&
    point[1] >= 0 && point[1] <= height;
  const validStats = ["heldOutP95Mm", "heldOutMaxMm"].every(key => finite(packet?.[key]) && packet[key] >= 0);
  if (packet?.version !== 1 || packet.image?.[0] !== width || packet.image?.[1] !== height ||
      !/^[0-9a-f]{64}$/.test(packet.imageSha256) ||
      !Array.isArray(packet.model) || packet.model.length !== 10 || !packet.model.every(finite) ||
      !Array.isArray(packet.controls) || packet.controls.length < 30 || packet.controls.length > 1000 ||
      !Array.isArray(packet.supportPx) || packet.supportPx.length < 3 || packet.supportPx.length > 1000 ||
      !packet.supportPx.every(inPhoto) || !validStats || packet.heldOutMaxMm < packet.heldOutP95Mm) {
    throw Error("Choose a calibrated grid file for this photo.");
  }
  if (packet.heldOutP95Mm > .45)
    throw Error("The held-back grid checks exceed 0.45 mm.");
  const model = packet.model, span = Math.max(width, height) / 2;
  function map([x,y]) {
    const u = (x-width/2)/span, v = (y-height/2)/span;
    const r2 = u*u+v*v, radial = 1+model[8]*r2+model[9]*r2*r2;
    const a = u*radial, b = v*radial, scale = 1+model[6]*a+model[7]*b;
    if (Math.abs(scale)<.15) throw Error("A trace point lies past the usable camera calibration.");
    return [(model[0]*a+model[1]*b+model[2])/scale,(model[3]*a+model[4]*b+model[5])/scale];
  }
  const residuals = packet.controls.map(control => {
    if (!inPhoto(control?.pixel) || !numberPair(control?.mm)) throw Error("A grid control is malformed.");
    const [x,y] = map(control.pixel);
    return Math.hypot(x-control.mm[0],y-control.mm[1]);
  });
  if (["pixel","mm"].some(key=>new Set(packet.controls.map(control=>control[key].join(","))).size!==packet.controls.length))
    throw Error("Grid controls must have distinct photo and measured positions.");
  const errors = [...residuals].sort((a,b)=>a-b);
  // Match NumPy's linear percentile used when the grid file is built.
  const rank=.95*(errors.length-1), below=Math.floor(rank), above=Math.ceil(rank);
  const controlP95=errors[below]+(errors[above]-errors[below])*(rank-below);
  if (controlP95>.45)
    throw Error("The grid model and its recorded controls disagree.");
  // A rejected measurement can remain in the fit diagnostics. It cannot
  // extend the area supported by the accurate measurements.
  const supportingControls=packet.controls.filter((_,index)=>residuals[index]<=photoPoseTolerance);
  const controlPoints=supportingControls.map(({mm})=>mm);
  const localSpacing=controlPoints.map(([x,y])=>controlPoints.reduce((nearest,[u,v])=>{
    const distance=(x-u)**2+(y-v)**2;
    return distance>0?Math.min(distance,nearest):nearest;
  },Infinity)).sort((a,b)=>a-b);
  const pitch=Math.sqrt(localSpacing[Math.floor(localSpacing.length/2)]);
  if(!finite(pitch))throw Error("The grid needs distinct measured positions.");
  // A hull can surround a wide blank while only sampling distant corners.
  // Three typical control spacings leaves room for ordinary occlusion.
  const gapLimitSquared=(3*pitch)**2;
  const hasNearbyControl=([x,y])=>controlPoints.some(([u,v])=>(x-u)**2+(y-v)**2<=gapLimitSquared);
  // The observed intersections define coverage. A saved packet can contain a
  // support polygon from a previous set of intersections.
  const support=convexHull(supportingControls.map(({pixel})=>pixel));
  if(support.length<3)throw Error("Measured grid points must span both photo axes.");
  function outside(point) {
    return support.some((corner,index)=>turn(corner,support[(index+1)%support.length],point)<-.001);
  }
  function evidence(points, edge=[], closed=false) {
    let gridGapSamples=points.map(map).filter(point=>!hasNearbyControl(point)).length;
    const path=edge.map(map);
    const segments=closed?path.length:Math.max(0,path.length-1);
    for(let i=0;i<segments;i++){
      const [x,y]=path[i], [u,v]=path[(i+1)%path.length];
      const steps=Math.ceil(Math.hypot(x-u,y-v)/pitch);
      // A malformed model cannot make a trace loop unbounded.
      if(steps>10000)throw Error("The grid scale is too small to check this trace.");
      for(let j=1;j<steps;j++){
        const t=j/steps;
        if(!hasNearbyControl([x+(u-x)*t,y+(v-y)*t]))gridGapSamples++;
      }
    }
    return {imageSha256:packet.imageSha256,controls:errors.length,
      heldOutP95Mm:packet.heldOutP95Mm,heldOutMaxMm:packet.heldOutMaxMm,
      unbracketedPoints:points.filter(outside).length,gridGapSamples};
  }
  return {map,evidence,rulerMapping:{model:[...model],image:[width,height]}};
}

function measureGridHole(grid,rims){
  if(rims.length!==4)throw Error("Mark two perpendicular pairs of opposite rim points.");
  const support=grid.evidence(rims);
  if(support.unbracketedPoints)
    throw Error("All four hole rim points must be inside the grid controls.");
  if(support.gridGapSamples)
    throw Error("The hole is too far from measured grid points. Retake the photo with nearby scale marks or record the center only.");
  const worstMmPerPixel=Math.max(...rims.map(point=>photoScale.localMmPerPixel(grid.map,point)));
  if(worstMmPerPixel>.25)
    throw Error("The hole has fewer than four image pixels per millimetre. Use a sharper close-up.");
  const [[x1,y1],[x2,y2],[x3,y3],[x4,y4]]=rims.map(grid.map);
  const first=[x2-x1,y2-y1],second=[x4-x3,y4-y3];
  const diametersMm=[Math.hypot(...first),Math.hypot(...second)];
  if(diametersMm.some(length=>length<.5||length>100))throw Error("Each hole diameter must be 0.5–100 mm.");
  const cosine=Math.abs(first[0]*second[0]+first[1]*second[1])/(diametersMm[0]*diametersMm[1]);
  if(cosine>Math.cos(75*Math.PI/180))
    throw Error("Measure two nearly perpendicular diameters across the same hole.");
  const centerDifferenceMm=Math.hypot(x1+x2-x3-x4,y1+y2-y3-y4)/2;
  if(Math.max(centerDifferenceMm,Math.abs(diametersMm[0]-diametersMm[1]))>photoPoseTolerance)
    throw Error("The two rim readings disagree by more than 0.45 mm. Review the cut rim or record its center only.");
  return {center:[(x1+x2+x3+x4)/4,(y1+y2+y3+y4)/4],
    radius:(diametersMm[0]+diametersMm[1])/4,diametersMm,centerDifferenceMm,worstMmPerPixel};
}

function centerFromPhotoRims(rims){
  const [[x1,y1],[x2,y2],[x3,y3],[x4,y4]]=rims;
  const a=[x2-x1,y2-y1],b=[x4-x3,y4-y3];
  const first=Math.hypot(...a),second=Math.hypot(...b);
  const shorter=Math.min(first,second);
  if(shorter<4 || Math.abs(a[0]*b[0]+a[1]*b[1])>.4*first*second)
    throw Error("Use two nearly perpendicular pairs of opposite rim points. Zoom in if needed.");
  const separation=Math.hypot(x1+x2-x3-x4,y1+y2-y3-y4)/2;
  if(separation>Math.max(2,shorter*.15))
    throw Error("The midpoints disagree. Mark both pairs on the same visible rim.");
  return {point:[(x1+x2+x3+x4)/4,(y1+y2+y3+y4)/4],searchRadius:shorter/2};
}

function validPhotoArc(arc) {
  const point = p => Array.isArray(p) && p.length === 2 && p.every(n => finite(n) && Math.abs(n) <= 10000);
  return Array.isArray(arc?.edge) && arc.edge.length >= 2 && arc.edge.length <= 1600 &&
    arc.edge.every(point) && arc.edge.slice(1).every((p, i) => p[0] !== arc.edge[i][0] || p[1] !== arc.edge[i][1]) &&
    Array.isArray(arc.landmarks) && arc.landmarks.length === 4 && arc.landmarks.every(point) &&
    new Set(arc.landmarks.map(([x,y])=>x+","+y)).size === 4;
}

function validPhotoPoseEvidence(item) {
  const validHash=hash=>typeof hash==="string"&&/^[a-f0-9]{64}$/.test(hash);
  const hashes=item.photoSourceHashes;
  if(hashes!==undefined&&(!Array.isArray(hashes)||hashes.length<1||hashes.length>2||
    !hashes.every(validHash)))return false;
  const hold=item.photoPoseHold;
  if(hold===undefined)return true;
  const edgeBounds=hold?.outlineBoundsMm;
  const edgeUpper=edgeBounds?.upper??0;
  const hotspots=hold?.outlineHotspotsPx;
  const diameterDifference=hold?.holeDiameterDifferenceMm;
  const slotDifference=hold?.slotRimDifferenceMm;
  const unmatched=hold?.unmatchedOpeningCenters;
  const errors=[hold?.spanDifferenceMm,hold?.heldOutLandmarkMm,hold?.worstLandmarkMm];
  return Array.isArray(hold?.imageHashes)&&hold.imageHashes.length===2&&hold.imageHashes.every(validHash)&&
    hold.imageHashes[0]!==hold.imageHashes[1]&&hashes?.some(hash=>hold.imageHashes.includes(hash))&&
    errors.every(value=>finite(value)&&value>=0)&&
    (edgeBounds===undefined||edgeBounds!==null&&finite(edgeBounds.lower)&&finite(edgeBounds.upper)&&
      edgeBounds.lower>=0&&edgeBounds.upper>=edgeBounds.lower)&&
    (hotspots===undefined||edgeBounds?.lower>photoPoseTolerance&&Array.isArray(hotspots)&&
      hotspots.length===2&&hotspots.every(point=>Array.isArray(point)&&point.length===2&&
        point.every(value=>finite(value)&&value>=0&&value<=100000)))&&
    (diameterDifference===undefined||finite(diameterDifference)&&
      diameterDifference>photoDiameterTolerance&&diameterDifference<=100)&&
    (slotDifference===undefined||finite(slotDifference)&&slotDifference>photoPoseTolerance)&&
    (unmatched===undefined||Array.isArray(unmatched)&&unmatched.length===2&&
      unmatched.every(count=>Number.isInteger(count)&&count>0&&count<=2048))&&
    hold.heldOutLandmarkMm<=hold.worstLandmarkMm&&
    (diameterDifference!==undefined||slotDifference!==undefined||unmatched!==undefined||
      Math.max(hold.spanDifferenceMm,hold.worstLandmarkMm,edgeUpper)>photoPoseTolerance);
}

function validPhotoReference(item) {
  const check=item.photoReference;
  const diagonal=check?.diagonalCheck;
  return check===undefined || (check && finite(check.checkErrorMm) && check.checkErrorMm>=0 &&
    check.checkErrorMm<=photoPoseTolerance && finite(check.worstMmPerPixel) &&
    check.worstMmPerPixel>=0 && check.worstMmPerPixel<=.25 &&
    (check.printedSpansMm===undefined||photoScale.validPrintSpans(check.printedSpansMm)) &&
    (diagonal===undefined||diagonal && photoScale.validPrintSpans(check.printedSpansMm) &&
      finite(diagonal.measuredMm) && diagonal.measuredMm>0 &&
      finite(diagonal.errorMm) && diagonal.errorMm>=0 && diagonal.errorMm<=photoPoseTolerance));
}

function validPhotoTagScale(item) {
  const check=item.photoTagScale;
  if(check===undefined)return true;
  return Boolean(check)&&check.imageSha256===item.photoSourceHashes?.[0]&&
    item.origin==="measured-photo-draft"&&item.photoEdgeSuggested===true&&
    Array.isArray(check.rulerErrorsMm)&&check.rulerErrorsMm.length===2&&
    [check.heldMarkerCornerMaxMm,check.fitMarkerCornerMaxMm,...check.rulerErrorsMm]
      .every(value=>finite(value)&&value>=0&&value<=photoPoseTolerance);
}

function approximatePhotoScale(shape) {
  return shape?.origin==="projected-photo-draft" ||
    Boolean(shape?.photoReference && !shape.photoReference.printedSpansMm) ||
    Boolean(shape?.photoJoin?.cardChecks?.some(card=>card && !card.printedSpansMm));
}

function validPhotoRulerEvidence(item) {
  const check=item.photoRulerHold;
  return check===undefined || (check && item.photoSourceHashes?.includes(check.imageSha256) &&
    (check.referenceKind===undefined||check.referenceKind==="printed-reference") &&
    finite(check.expectedMm) && check.expectedMm>0 && check.expectedMm<=2000 &&
    finite(check.observedMm) && check.observedMm>0 &&
    Math.abs(check.expectedMm-check.observedMm)>photoPoseTolerance);
}

function closestOnArc(point, edge) {
  let best = { distance: Infinity };
  for (let i = 0; i < edge.length - 1; i++) {
    const [x, y] = edge[i], [u, v] = edge[i + 1];
    const dx = u - x, dy = v - y;
    const fraction = Math.max(0, Math.min(1, ((point[0] - x) * dx + (point[1] - y) * dy) / (dx * dx + dy * dy)));
    const position = [x + fraction * dx, y + fraction * dy];
    const distance = Math.hypot(point[0] - position[0], point[1] - position[1]);
    if (distance < best.distance) best = { distance, at: i + fraction, position };
  }
  return best;
}

function overlapJoin(edge, other, fromEnd, tolerance) {
  const direction=fromEnd?-1:1;
  let i=fromEnd?edge.length-1:0, travelled=0, best;
  for (; i+direction>=0 && i+direction<edge.length; i+=direction) {
    const [x,y]=edge[i], [u,v]=edge[i+direction];
    const length=Math.hypot(u-x,v-y);
    const endDistance=travelled+length;
    for(let trim=Math.ceil((travelled-1e-9)*4)/4;trim<=Math.min(4,endDistance);trim+=.25){
      const fraction=Math.max(0,(trim-travelled)/length), point=[x+(u-x)*fraction,y+(v-y)*fraction];
      const onOther=closestOnArc(point,other);
      if(!best||onOther.distance<best.other.distance)
        best={point,at:i+direction*fraction,trim,other:onOther};
      if(onOther.distance<=tolerance)return best;
    }
    travelled=endDistance;
    if(travelled>4)break;
  }
  return best;
}


function comparePhotoLandmarks(first, second, oppositeFace=false) {
  const valid = marks => Array.isArray(marks) && marks.length === 4 &&
    marks.every(p => Array.isArray(p) && p.length === 2 && p.every(finite)) &&
    new Set(marks.map(p=>p.join(","))).size === 4;
  if(!valid(first)||!valid(second))throw Error("Record four distinct shared points in each photo.");
  const triangle = ([[x,y],[u,v],[p,q]]) => {
    const area = (u-x)*(q-y)-(v-y)*(p-x);
    const longestSide = Math.max(Math.hypot(u-x,v-y),Math.hypot(p-u,q-v),Math.hypot(p-x,q-y));
    return {area, altitude:Math.abs(area)/longestSide};
  };
  const a = triangle(first), b = triangle(second);
  // Leave room for positional error on both sides of the orientation check.
  if (Math.min(a.altitude,b.altitude)<=2*photoPoseTolerance)
    throw Error("Choose three shared landmarks spread across the piece. Include an off-center point, then mark a separate fourth check point.");
  const reversed=Math.sign(a.area)!==Math.sign(b.area);
  if(reversed!==oppositeFace)
    throw Error(oppositeFace?
      "The selected landmarks have the same orientation. Mark the same locations in the same physical order on the opposite face.":
      "Shared landmarks reverse sides between photos. Check their order or select the opposite-face comparison.");
  const reflect=([x,y])=>[oppositeFace?-x:x,y];
  const alignedSecond=second.map(reflect);
  const center = marks => marks.slice(0, 3).reduce(([x,y],[u,v]) => [x + u / 3, y + v / 3], [0, 0]);
  const [ax, ay] = center(first), [bx, by] = center(alignedSecond);
  let dot = 0, cross = 0;
  for (let i = 0; i < 3; i++) {
    const [x, y] = first[i], [u, v] = alignedSecond[i];
    dot += (u - bx) * (x - ax) + (v - by) * (y - ay);
    cross += (u - bx) * (y - ay) - (v - by) * (x - ax);
  }
  const angle = Math.atan2(cross, dot), cosine = Math.cos(angle), sine = Math.sin(angle);
  const map = point => {
    const [x,y]=reflect(point);
    return [ax + (x-bx)*cosine - (y-by)*sine, ay + (x-bx)*sine + (y-by)*cosine];
  };
  const checks = second.map(map).map(([x,y],i) =>
    Math.hypot(x-first[i][0], y-first[i][1]));
  let worstSpan={points:[1,2],firstMm:0,secondMm:0,differenceMm:0};
  for(let i=0;i<4;i++){
    for(let j=i+1;j<4;j++){
      const span=marks=>Math.hypot(marks[j][0]-marks[i][0],marks[j][1]-marks[i][1]);
      const firstMm=span(first),secondMm=span(second),differenceMm=Math.abs(firstMm-secondMm);
      if(differenceMm>worstSpan.differenceMm||!worstSpan.firstMm)
        worstSpan={points:[i+1,j+1],firstMm,secondMm,differenceMm};
    }
  }
  return {map, heldOutLandmarkMm:checks[3], worstLandmarkMm:Math.max(...checks), worstSpan};
}

function comparePhotoOutlines(first, second, alignment) {
  for(const points of [first,second]){
    if(points.length<3||points.length>1600)throw Error("Trace each full cut edge using 3–1,600 points.");
    checkTrace(points);
  }
  const aligned=second.map(alignment.map);
  const close=points=>[...points,points[0]];
  const views=[close(first),close(aligned)];
  let lower=0, upper=0, observedAt=null;
  for(const [iView,edge] of views.entries()){
    const other=views[1-iView];
    const recordSample=(sample,at)=>{
      if(sample.distance>lower){
        lower=sample.distance;
        observedAt=iView===0?[at,sample.at]:[sample.at,at];
      }
      return sample.distance;
    };
    const lengths=edge.slice(1).map(([x,y],i)=>Math.hypot(x-edge[i][0],y-edge[i][1]));
    const spacing=Math.max(.15,lengths.reduce((sum,length)=>sum+length,0)/8000);
    let last=recordSample(closestOnArc(edge[0],other),0);
    for(const [i,length] of lengths.entries()){
      const [x,y]=edge[i], [u,v]=edge[i+1];
      const steps=Math.ceil(length/spacing);
      const step=length/steps;
      for(let k=1;k<=steps;k++){
        const fraction=k/steps;
        const next=recordSample(closestOnArc([x+(u-x)*fraction,y+(v-y)*fraction],other),i+fraction);
        // Distance to the other contour changes by at most the distance travelled.
        upper=Math.max(upper,last,next,(last+next+step)/2);
        last=next;
      }
    }
  }
  return {lower,upper,observedAt};
}

function compareLongPhotoSlots(first, second, alignment){
  checkTrace(first);
  checkTrace(second);
  const dot=([x,y],[u,v])=>x*u+y*v;
  function slotAxes(path){
    const hull=convexHull(path);
    let best=null;
    for(const [index,[x,y]] of hull.entries()){
      const [u,v]=hull[(index+1)%hull.length];
      const length=Math.hypot(u-x,v-y);
      const direction=[(u-x)/length,(v-y)/length];
      const normal=[-direction[1],direction[0]];
      const side=hull.map(point=>dot(point,normal));
      const width=Math.max(...side)-Math.min(...side);
      if(!best||width<best.width)best={direction,width};
    }
    return best;
  }
  const aligned=second.map(alignment.map);
  const firstAxes=slotAxes(first), secondAxes=slotAxes(aligned);
  const [x,y]=firstAxes.direction;
  const across=[-y,x];
  const station=point=>dot(point,firstAxes.direction);
  const extents=[first,aligned].map(path=>{
    const stations=path.map(station);
    return [Math.min(...stations),Math.max(...stations)];
  });
  if(extents.some(([low,high],i)=>(high-low)<3*[firstAxes.width,secondAxes.width][i])||
     Math.abs(dot(firstAxes.direction,secondAxes.direction))<.97)return null;
  const start=Math.max(extents[0][0],extents[1][0]), end=Math.min(extents[0][1],extents[1][1]);
  if(end-start<.7*Math.max(...extents.map(([low,high])=>high-low)))return null;
  function rims(path,at){
    const intersections=[];
    for(const [i,point] of path.entries()){
      const next=path[(i+1)%path.length], a=station(point), b=station(next);
      if((a>at)===(b>at))continue;
      const fraction=(at-a)/(b-a);
      intersections.push(dot(point,across)+fraction*(dot(next,across)-dot(point,across)));
    }
    if(intersections.length!==2)return null;
    const [a,b]=intersections;
    return {width:Math.abs(a-b),center:(a+b)/2};
  }
  const profiles=[first,aligned].map(path=>[.15,.25,.35,.45,.55,.65,.75,.85]
    .map(fraction=>rims(path,start+(end-start)*fraction)));
  if(profiles.some(profile=>profile.includes(null)))return null;
  const overlappingSections=profiles[0].filter(({center,width},i)=>{
    const other=profiles[1][i];
    return Math.abs(center-other.center)<(width+other.width)/2;
  }).length;
  if(overlappingSections<profiles[0].length/2)return null;
  const report=profiles.map((profile,i)=>{
    const middle=profile.map(section=>section.width).sort((a,b)=>a-b);
    return {enclosingWidth:[firstAxes.width,secondAxes.width][i], medianGap:(middle[3]+middle[4])/2,
      bow:Math.max(...profile.map(({center},index)=>
        Math.abs(center-profile[0].center-index*(profile[7].center-profile[0].center)/7)))};
  });
  return {first:report[0],second:report[1],sections:profiles[0].length,
    largestGapDifference:Math.max(...profiles[0].map(({width},i)=>Math.abs(width-profiles[1][i].width)))};
}

function compareMarkedPhotoCenters(first, second, alignment) {
  const aligned=second.map(alignment.map);
  const candidates=first.map(([x,y])=>aligned.flatMap(([u,v],index)=>
    Math.hypot(u-x,v-y)<=photoPoseTolerance?[index]:[]));
  const owners=new Int32Array(aligned.length).fill(-1);
  function claim(index,visited){
    const free=candidates[index].find(target=>!visited[target]&&owners[target]===-1);
    if(free!==undefined){
      owners[free]=index;
      return true;
    }
    for(const target of candidates[index]){
      if(visited[target])continue;
      visited[target]=1;
      if(claim(owners[target],visited)){
        owners[target]=index;
        return true;
      }
    }
    return false;
  }
  let matched=0;
  for(let index=0;index<first.length;index++){
    if(claim(index,new Uint8Array(aligned.length)))matched++;
  }
  const targetSupport=new Uint16Array(aligned.length);
  for(const choices of candidates)for(const target of choices)targetSupport[target]++;
  const uniquePairs=[], unmatchedSecondIndices=[];
  for(let target=0;target<owners.length;target++){
    const source=owners[target];
    if(source===-1)unmatchedSecondIndices.push(target);
    else if(candidates[source].length===1&&targetSupport[target]===1)uniquePairs.push([source,target]);
  }
  return {matched,unmatchedFirst:first.length-matched,unmatchedSecond:unmatchedSecondIndices.length,
    uniquePairs,unmatchedSecondIndices};
}

function tracePosition(points,at){
  const index=Math.floor(at),fraction=at-index;
  const [x,y]=points[index%points.length];
  const [u,v]=points[(index+1)%points.length];
  return [x+(u-x)*fraction,y+(v-y)*fraction];
}

function alignmentSide([u,v],[w,z],[x,y]){
  return (w-u)*(y-v)-(z-v)*(x-u);
}

const alignmentRetake="Retake both photos with four shared alignment points surrounding the full cut edge. Keep separate check points near the ends and openings.";
const edgeAlignmentRetake="Surround the observed edge with shared alignment points at leather height.";

function edgeOutsideAlignmentArea(trace,area){
  return trace.some(point=>area.some((a,i)=>{
    const b=area[(i+1)%4];
    return alignmentSide(a,b,point)<-1e-6*Math.hypot(b[0]-a[0],b[1]-a[1]);
  }));
}

function photoAlignmentCoverage(review){
  const area=review?.comparison?.alignmentAreaPx;
  if(!area)return "";
  const first=edgeOutsideAlignmentArea(review.outline,area),second=edgeOutsideAlignmentArea(review.rimPoints,area);
  if(!first&&!second)return "";
  const subject=first&&second?"Both outlines extend":first?"The first outline extends":"The second outline extends";
  return subject+" outside the alignment marks. The edge comparison there relies on extrapolation. "+alignmentRetake;
}

function edgesOutsideAlignmentArea(part){
  return (part?.visibleEdges||[]).filter(edge=>edge.alignmentAreaPx&&
    edgeOutsideAlignmentArea(edge.points,edge.alignmentAreaPx));
}

function observedEdgeAlignmentNotice(features){
  const edges=[features,...(features?.otherParts||[])].flatMap(edgesOutsideAlignmentArea);
  if(!edges.length)return "";
  const names=edges.map(edge=>edge.label).join(", ");
  return "Alignment relies on extrapolation outside the marked area for "+names+". "+edgeAlignmentRetake;
}

function compareUnscaledPhotoPair(first, second) {
  if(first.hash===second.hash)throw Error("Choose a different photo of the same piece.");
  const oppositeFace=second.oppositeFace===true;
  const usesLeatherChecks=Boolean(first.leatherChecks?.length||second.leatherChecks?.length);
  const inside=(area,point)=>area.every((a,i)=>alignmentSide(a,area[(i+1)%4],point)>0);
  for(const view of [first,second]){
    const points=view.landmarks;
    if(points.length!==6||new Set(points.map(point=>point.join(","))).size!==6)
      throw Error("Mark six distinct shared points in each photo.");
    if(view.edge.length<3||view.edge.length>1600)throw Error("Trace the complete visible cut edge in both photos.");
    const outline=points.slice(0,4);
    if(view===second&&oppositeFace)outline.reverse();
    if(!points.slice(4).every(point=>inside(outline,point)))
      throw Error(view===second&&oppositeFace?
        "Mark the same four points in the same physical order. They should run counterclockwise on the reverse face. Keep check points 5 and 6 inside.":
        "Place points 5 and 6 inside the four clockwise alignment points.");
    if(usesLeatherChecks){
      const checks=view.leatherChecks||[];
      if(checks.length!==2||new Set([...points,...checks].map(point=>point.join(","))).size!==8)
        throw Error("Mark the same two separate leather points in both photos, apart from the six alignment marks.");
      if(!checks.every(point=>inside(outline,point)&&owned.insideWithClearance(view.edge,{cx:point[0],cy:point[1],radius:0})))
        throw Error("Place both leather points inside the traced leather and the area enclosed by the alignment points.");
    }
  }
  const reverse=([x,y])=>[-x,y];
  const target=second.landmarks.slice(0,4);
  const project=photoScale.projectiveBetween(first.landmarks.slice(0,4),oppositeFace?target.map(reverse):target);
  const map=oppositeFace?point=>reverse(project(point)):project;
  const outline=first.edge.map(map);
  checkTrace(outline);
  const misses=(from,to)=>from.map((point,index)=>{
    const [x,y]=map(point), [u,v]=to[index];
    return Math.hypot(x-u,y-v);
  });
  const heldLandmarksPx=misses(first.landmarks.slice(4),second.landmarks.slice(4));
  const {lower,upper,observedAt}=comparePhotoOutlines(second.edge,first.edge,{map});
  if(!heldLandmarksPx.every(finite)||!finite(upper))throw Error("The marked points could not be compared.");
  const comparison={heldLandmarksPx,edgeBoundsPx:[lower,upper],alignmentAreaPx:oppositeFace?[...target].reverse():target};
  if(oppositeFace)comparison.oppositeFace=true;
  if(usesLeatherChecks)comparison.leatherLandmarksPx=misses(first.leatherChecks,second.leatherChecks);
  if(observedAt&&lower>=.5)
    comparison.edgeHotspotsPx=[tracePosition(second.edge,observedAt[0]),tracePosition(outline,observedAt[1])];
  return {outline,rimPoints:second.edge,comparison};
}

function leatherAlignmentNotice(comparison){
  if(!comparison?.leatherLandmarksPx)return "";
  const checks=comparison.leatherLandmarksPx.map(n=>n.toFixed(1)).join(" and ");
  const held=Math.max(...comparison.heldLandmarksPx);
  if(held>3)
    return "The alignment check points disagree. Recheck the six shared marks before interpreting the leather mark misses of "+checks+" px.";
  if(Math.max(...comparison.leatherLandmarksPx)>Math.max(3,2*held))
    return "Leather marks miss by "+checks+" px after photo alignment. Check for moved leather, different pose or mismarked points before combining views.";
  return "Leather mark misses are "+checks+" px. Two points check local alignment only. Verify the full cut edge and physical scale.";
}

function joinPhotoArcs(first, second) {
  if (!validPhotoArc(first) || !validPhotoArc(second)) throw Error("Record a visible edge and four shared landmarks for each view.");
  const tolerance=.45;
  const alignment=comparePhotoLandmarks(first.landmarks,second.landmarks);
  if(alignment.worstLandmarkMm>tolerance)
    throw Error("Shared landmarks disagree by "+alignment.worstLandmarkMm.toFixed(2)+" mm. Recheck both scales and landmarks.");
  const {map,heldOutLandmarkMm}=alignment;
  const edge = second.edge.map(map);
  const tail=overlapJoin(first.edge,edge,true,tolerance), head=overlapJoin(first.edge,edge,false,tolerance);
  if(head.at>=tail.at)throw Error("The first view leaves too little of the cut edge to join.");
  const from=tail.other, to=head.other;
  const joinGapMm = Math.max(from.distance, to.distance);
  if (joinGapMm > tolerance)
    throw Error("The visible cut edges have a " + joinGapMm.toFixed(2) + " mm gap. Add a view exposing both joins.");
  const lo = Math.min(from.at, to.at), hi = Math.max(from.at, to.at);
  const inside = edge.filter((_, index) => index > lo && index < hi);
  if (from.at > to.at) inside.reverse();
  const addition = [from.position, ...inside, to.position];
  const novel = [...addition, ...addition.slice(1).map(([x,y],i) =>
    [(x+addition[i][0])/2,(y+addition[i][1])/2])];
  if (!novel.some(point => closestOnArc(point, first.edge).distance > tolerance))
    throw Error("Both views cover the same edge. Add a view showing the missing cut.");
  const near = (p,q) => Math.hypot(p[0]-q[0],p[1]-q[1]) < .00001;
  const primary=first.edge.filter((_,index)=>index>head.at&&index<tail.at);
  const points = [head.point,...primary,tail.point];
  for (const point of addition) if (!near(points.at(-1), point)) points.push(point);
  if (near(points.at(-1),points[0])) points.pop();
  checkTrace(points);
  return {points, joinGapMm, heldOutLandmarkMm, overlapTrimMm:[head.trim,tail.trim]};
}

function traceToMillimetres(points,marks,distance,height){
  return calibratedTrace(points,marks,distance,height).points;
}

function unmeasuredCenters(shape) {
  return (shape.photoCenters || []).filter(center=>center.mark===null);
}

function recordHoleDiameter(project, source, index, diameter) {
  const center=source.photoCenters?.[index];
  if(!center)throw Error("Choose a numbered photo hole center on this outline.");
  if(center.mark!==null)throw Error("This photo center already has a recorded diameter.");
  if(diameter<.5||diameter>100)throw Error("Use a measured diameter of 0.5–100 mm.");
  const extent=bounds(source.points);
  const id=source.id+"-diameter-"+(index+1);
  if(project.shapes.some(shape=>shape.id===id))throw Error("This diameter is already recorded.");
  const mark={id,kind:"circle",layer:"photo draft",origin:"operator-entered-diameter",
    cx:extent.x+center.point[0],cy:extent.y+center.point[1],radius:diameter/2};
  const updated={...source,photoCenters:source.photoCenters.map((item,i)=>i===index?{...item,mark:id}:item)};
  const original=owned.pieceIndex(project,source.id);
  const piece=owned.makePiece({...project,shapes:[...project.shapes,mark]},source.id,
    [...(original?.marks||[]),id],checkTrace);
  if(original?.paths)piece.paths=[...original.paths];
  return {changes:[updated,mark],selected:source.id,addOwnedPiece:piece,photoDiameter:index+1};
}

const relativeWidthRequest = new RegExp("^make (.+?) " + number + " mm (wider|narrower)$", "i");

function splitEditRequest(request) {
  const named = request.match(/^((?:measure|move\b.+?|set\b.+?|make (?:this piece|both linked pieces)\b.+?))\s+for\s+(.+)$/i);
  if (named) return { action: named[1], name: named[2].trim() };
  const relative = request.match(relativeWidthRequest);
  if (relative && !["this piece", "both linked pieces"].includes(relative[1].toLowerCase()))
    return { action: "make this piece " + relative[2] + " mm " + relative[3], name: relative[1].trim() };
  return { action: request };
}

function photographedDimensions(review, name) {
  const features = review.features;
  const primary = { label: features?.outlineLabel, outline: review.outline,
    partialOutline: review.partialOutline };
  const matches = name ? [primary, ...(features?.otherParts || [])]
    .filter(part => part.label?.toLowerCase() === name.toLowerCase()) : [primary];
  if (matches.length !== 1) throw Error("Use an exact, unique part name from the photo review.");
  const [part] = matches;
  const label = part.label ? part.label + " · " : "";
  if (part.partialOutline)
    return label + "Only the visible section is traced. Full dimensions need the complete perimeter and two measured spans.";
  const {width, height} = bounds(part.outline);
  return label + width.toFixed(1) + " × " + height.toFixed(1) +
    " px in the " + (review.composite ? "composite" : features ? "photo" : "comparison") +
    " view. Physical size unverified.";
}

function propose(project, selected, text) {
  const command = text.trim().toLowerCase();
  if(command==="join connected outline")return joined(project,selected,checkTrace);
  let m = command.match(new RegExp("^make (?:a )?card sleeve " + number +
    " mm wide with (?:a )?" + number + " mm front and (?:a )?" + number + " mm back$"));
  if(m) return seam.draftSleeve(project,+m[1],+m[3],bounds,+m[2]);
  m = command.match(new RegExp("^make (?:a )?card sleeve " + number + "\\s*[x×]\\s*" + number + " mm$"));
  if(m) return seam.draftSleeve(project,+m[1],+m[2],bounds);
  m = command.match(new RegExp("^make (?:a )?" + number + "\\s*[x×]\\s*" + number + " mm rectangle$"));
  if (m) {
    const w = +m[1], h = +m[2];
    if (!(w>0 && h>0 && w<=2000 && h<=2000)) throw Error("Use dimensions from 0 to 2000 mm.");
    return { id: "draft-"+Date.now(), kind:"outline", layer:"new draft", closed:true,
      points:[[0,0],[w,0],[w,h],[0,h]] };
  }
  const source = project.shapes.find(s => s.id === selected && s.kind === "outline");
  if (!source) throw Error("Select an outline first.");
  const b = bounds(source.points);
  if (command === "measure") return { measurement:b };
  m=command.match(new RegExp("^set photo hole (\\d+) diameter to "+number+" mm$"));
  if(m)return recordHoleDiameter(project,source,+m[1]-1,+m[2]);
  const relative = command.match(relativeWidthRequest);
  let relativeWidth;
  if (relative) {
    const [, target, amount, direction] = relative;
    if (!(+amount > 0 && +amount <= 2000)) throw Error("Use a width change greater than 0 mm and at most 2000 mm.");
    relativeWidth = b.width + (direction === "wider" ? +amount : -amount);
    if (!(relativeWidth > 0 && relativeWidth <= 2000))
      throw Error("The resulting width must be greater than 0 mm and at most 2000 mm.");
    if (target === "both linked pieces") return seam.proposePairResize(project, selected, relativeWidth, bounds);
  }
  m=command.match(new RegExp("^set paired width to " + number + " mm$"));
  if (m) return seam.proposePairResize(project,selected,+m[1],bounds);
  if (seam.pairFor(project,selected)) throw Error("This outline is linked. Use set paired width to keep both hole layouts aligned.");
  m = command.match(new RegExp("^move (right|left|up|down) " + number + " mm$"));
  if (m) {
    const n = +m[2], x = m[1]==="right"?n:m[1]==="left"?-n:0, y=m[1]==="down"?n:m[1]==="up"?-n:0;
    if (n>2000) throw Error("Use an offset of 2000 mm or less.");
    const moved={...source,points:source.points.map(([a,d])=>[a+x,d+y])};
    const piece=owned.pieceIndex(project,source.id);
    if(!piece)return moved;
    owned.makePiece(project,source.id,piece.marks,checkTrace);
    const shapes=new Map(project.shapes.map(shape=>[shape.id,shape]));
    const features=[...piece.marks,...(piece.paths||[])].map(id=>{
      const shape=shapes.get(id);
      if(!shape)throw Error("A confirmed feature is missing: "+id);
      return shape.kind==="circle"?{...shape,cx:shape.cx+x,cy:shape.cy+y}:
        {...shape,points:shape.points.map(([a,b])=>[a+x,b+y])};
    });
    return {changes:[moved,...features],selected:source.id,ownedMove:features.length};
  }
  m = command.match(new RegExp("^set width to " + number + " mm$"));
  const width = m ? +m[1] : relative?.[1] === "this piece" ? relativeWidth : undefined;
  if (b.width > 0 && width > 0 && width <= 2000) {
    if(owned.pieceIndex(project,source.id))throw Error("Resize needs an explicit stitch or hole placement plan for this piece.");
    return {...source, points:source.points.map(([x,y]) => [b.x+(x-b.x)*width/b.width,y])};
  }
  throw Error("Try measure, move right 10 mm, set width to 110 mm, or make a 100 x 70 mm rectangle.");
}

function pathData(points, closed) {
  return points.map(([x,y],i) => (i?"L":"M")+x.toFixed(4)+" "+y.toFixed(4)).join(" ")+(closed?" Z":"");
}

function draftSvg(shape,features=[],photoDraft=owned.photoDraftShape(shape)) {
  const b = bounds(shape.points), width=Math.max(b.width+20,120), height=b.height+30;
  const d = pathData(shape.points.map(([x,y])=>[x-b.x+10,y-b.y+10]),shape.closed);
  const unknown=unmeasuredCenters(shape).length;
  const label=unknown?"DRAFT · "+unknown+" holes need diameters":features.length?"DRAFT outline and measured features":
    shape.closed?"DRAFT outline only":"DRAFT open segment";
  const marks=features.map(feature=>feature.kind==="circle"?
    '<circle cx="'+(feature.cx-b.x+10).toFixed(4)+'" cy="'+(feature.cy-b.y+10).toFixed(4)+
      '" r="'+feature.radius.toFixed(4)+'" fill="none" stroke="black" stroke-width="0.25"/>':
    '<path'+(feature.edgeConnected?' data-edge-connected="true"':'')+' d="'+
      pathData(feature.points.map(([x,y])=>[x-b.x+10,y-b.y+10]),feature.closed)+
      '" fill="none" stroke="black" stroke-width="0.25"/>').join("");
  const hold=photoDraft?'<title>Photo draft for inspection only</title><text x="10" y="5" font-size="3">PHOTO DRAFT — DO NOT CUT</text>':"";
  return '<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'mm" height="'+height+'mm" viewBox="0 0 '+width+' '+height+'">'+hold+'<path d="'+d+'" fill="none" stroke="black" stroke-width="0.25"/>'+marks+'<path d="M10 '+(height-10)+' h100" stroke="black" stroke-width="0.25"/><text x="10" y="'+(height-4)+'" font-size="3">'+label+' · 100 mm reference</text></svg>';
}

function pairedDraftSvg(project,selected){
  const pair=seam.pairFor(project,selected);
  if(!pair)throw Error("Select a linked piece before exporting the pair.");
  const generated=seam.generatedSleeveForPrint(project,pair,bounds);
  for(const side of pair.pieces)owned.requireCutEvidence(project,side.outline);
  const shapes=new Map(project.shapes.map(shape=>[shape.id,shape]));
  const top=bounds(shapes.get(pair.pieces[0].outline).points);
  seam.proposePairResize(project,selected,top.width,bounds);
  const parts=pair.pieces.map(side=>{
    const outline=shapes.get(side.outline);
    return {outline,box:bounds(outline.points),holes:side.holes.map(id=>shapes.get(id))};
  });
  const width=Math.max(130,...parts.map(p=>p.box.width+25));
  const height=Math.max(130,parts.reduce((sum,p)=>sum+p.box.height+12,20));
  if(width>191.9||height>255.4)throw Error("Linked pair exceeds a Letter sheet with 12 mm margins. This export does not tile.");
  let y=16, markup="";
  for(const [i,p] of parts.entries()){
    const tx=x=>x-p.box.x+10, ty=v=>v-p.box.y+y;
    const label=generated&&pair.registration==="bottom"?
      (i===0?"Sleeve front":"Sleeve back"):"Piece "+(i+1);
    markup+='<text x="10" y="'+(y-2)+'" font-size="3.5">'+label+'</text>';
    markup+='<path d="'+pathData(p.outline.points.map(([x,v])=>[tx(x),ty(v)]),true)+'" fill="none" stroke="black" stroke-width="0.25"/>';
    for(const h of p.holes)
      markup+='<circle cx="'+tx(h.cx).toFixed(4)+'" cy="'+ty(h.cy).toFixed(4)+'" r="0.45" fill="none" stroke="black" stroke-width="0.18"/>';
    y+=p.box.height+12;
  }
  const photoDraft=owned.photoDraftSource(project)||parts.some(part=>owned.photoDraftShape(part.outline));
  const caption=photoDraft?"PHOTO DRAFT — DO NOT CUT":"DRAFT | Match the two pieces on paper";
  return '<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'mm" height="'+height+'mm" viewBox="0 0 '+width+' '+height+'">'+
    '<text x="10" y="7" font-size="4">'+caption+'</text>'+markup+
    '<path d="M10 '+(height-8)+' h100 M'+(width-8)+' 15 v100" stroke="black" stroke-width="0.25"/>'+
    '<text x="10" y="'+(height-3)+'" font-size="3">100 mm in both directions. Circles mark hole centers.</text></svg>';
}

const piecePrintTools={bounds,checkTrace,pathData,rejoin:(original,id)=>joined(original,id,checkTrace)};

function rejectLinkedInteriorPaths(reference,pair){
  for(const piece of pair.pieces){
    const original=reference.shapes.find(shape=>shape.id===piece.outline);
    if(owned.interiorPaths(reference,original,bounds).length)
      throw Error("This linked piece has interior paths. Export confirmed original pieces before resizing.");
  }
}

function checkLinkedOriginal(project,reference,pair,id,expectedWidth,generated){
  if (!project.sourceSha256) return false;
  if (!reference || project.sourceSha256!==reference.sourceSha256 || project.unit!==reference.unit)
    throw Error("Choose the original reference project for this pattern.");
  const originalIds=new Set(reference.shapes.map(shape=>shape.id));
  const overlapsOriginal=pair.pieces.some(piece=>[piece.outline,...piece.holes].some(id=>originalIds.has(id)));
  if (!overlapsOriginal && (generated??seam.generatedSleeveForPrint(project,pair,bounds))) return false;
  seam.checkPairAgainstReference(project,reference,id,expectedWidth,bounds);
  rejectLinkedInteriorPaths(reference,pair);
  return true;
}

function paperTemplate(project,reference,id,paper,expectedWidth){
  if(!["A4","Letter"].includes(paper))throw Error("Choose Letter or A4 paper.");
  if(project.sourceKind==="finished-product-hypothesis")
    throw Error("Use measured flat geometry before printing a finished-photo hypothesis.");
  const pair=seam.pairFor(project,id);
  if(pair){
    for(const piece of pair.pieces)owned.requireCutEvidence(project,piece.outline);
    const shapes=new Map(project.shapes.map(shape=>[shape.id,shape]));
    const generated=seam.generatedSleeveForPrint(project,pair,bounds);
    if(checkLinkedOriginal(project,reference,pair,id,expectedWidth,generated)){
      for(const piece of pair.pieces)for(const mark of owned.nearbyMarks(reference,piece.outline))
        if(!piece.holes.includes(mark))throw Error("Original mark "+mark+" is missing from the linked pair.");
    }
    const width=bounds(shapes.get(pair.pieces[0].outline).points).width;
    seam.proposePairResize(project,id,width,bounds);
    const bottomAligned=generated&&pair.registration==="bottom";
    const parts=pair.pieces.map((piece,index)=>({shape:shapes.get(piece.outline),
      marks:piece.holes.map(h=>shapes.get(h)), ...(bottomAligned?{
        label:project.assemblyEvidence?.pieces.find(p=>p.outline===piece.outline)?.name ||
          (index===0?"Sleeve front":"Sleeve back"), bottomAligned,
      }:{})}));
    const print=owned.printLayout(parts,paper,{bounds,pathData},
      owned.photoDraftSource(project)||parts.some(part=>owned.photoDraftShape(part.shape)));
    return bottomAligned?{...print,designDraft:true}:print;
  }
  return owned.printPiece(project,reference,id,paper,piecePrintTools);
}

const collectedScaleRequest="Take a flat photo with a verified two-axis scale at the leather surface before cutting.";
const photoOffPlaneNotice="The leather and scale are in different planes. Retake the photo with the scale at leather face height.";
const photoStackedNotice="Separate the stacked pieces. Photograph each piece flat with measured marks level with its leather face, even if the ruler itself checks out.";
const collectedHiddenEdgesRequest="Photograph any hidden cut edges, back sides or joins before assembly.";

function photoPlaneNotice(state) {
  if(state==="stacked")return photoStackedNotice;
  return state==="off-plane"?photoOffPlaneNotice:"";
}

function partialEdgeCaptureStep(part) {
  return part.name+". Take a second overhead photo of the same flat piece. Show the missing cut edge and a stretch beyond each end where the two edge traces will overlap. Include measured marks along both axes in the leather plane. Mark the same four distinct points in the same order, using three spread across the piece and a separate fourth for checking.";
}

function photoJoinEndpointLabel(end, names) {
  const part = names[end.part];
  if (end.attachment === "punched") return part + " punched attachment (" + end.site + ")";
  if (end.attachment === "sewn") return part + " sewn attachment (" + end.site + ")";
  return part + " hole " + (end.center + 1);
}

function assemblyJoinLines(evidence, names, partIndex, includeSupported) {
  const lines = [];
  for (const join of evidence?.observedJoins || []) {
    if (partIndex !== undefined && !join.pieces.includes(partIndex)) continue;
    lines.push("Join observation for " + join.pieces.map(index => names[index]).join(" and ") + ". " + join.note);
  }
  for (const join of evidence?.photoJoins || []) {
    if (partIndex !== undefined && !join.ends.some(end => end.part === partIndex)) continue;
    if (join.support === "supported" && !includeSupported) continue;
    const meeting = join.ends.map(end => photoJoinEndpointLabel(end, names)).join(" and ");
    const prefix = join.support === "supported" ? "Photo evidence for " : "Unverified join between ";
    lines.push(prefix + meeting + ". " + join.note);
  }
  return [...new Set(lines)];
}

function describeAssemblyJoins(project, name) {
  const features = project.photoReview?.features;
  const evidence = project.unit === "px" ? features : project.assemblyEvidence;
  const names = project.unit === "px" ?
    [features?.outlineLabel, ...(features?.otherParts || []).map(part => part.label)] :
    (evidence?.pieces || []).map(part => part.name);
  let index;
  if (name) {
    const matches = names.flatMap((label, i) => label?.toLowerCase() === name.trim().toLowerCase() ? [i] : []);
    if (matches.length !== 1) throw Error("Use an exact, unique part name from the assembly list.");
    [index] = matches;
  }
  const lines = assemblyJoinLines(evidence, names, index, true);
  return lines.length ? lines.join("\n") : "No join observations have been recorded" +
    (index === undefined ? " in this project." : " for " + names[index] + ".");
}

const isCaptureInstruction=note=>/^(capture|photograph|take|show|measure|retake|include|lay|open|record|add|use)\b/i.test(note);

function nextPhotoInstruction(project, selected, requestedPart) {
  const captureStep=notes=>notes?.find(isCaptureInstruction);
  const flat="Photograph the whole piece lying flat. Show the full cut edge and raise the measured marks along both axes until they are level with the visible leather surface.";
  if(project.unit==="px"){
    const {features,missing,scalePlane}=project.photoReview;
    if(!requestedPart){
      if(scalePlane==="stacked")return photoStackedNotice;
      if(photoAlignmentCoverage(project.photoReview))
        return alignmentRetake;
      const instruction=captureStep(missing)||flat;
      return observedEdgeAlignmentNotice(features)?instruction+" "+edgeAlignmentRetake:instruction;
    }
    const names=[features?.outlineLabel,...(features?.otherParts||[]).map(part=>part.label)];
    const requested=requestedPart.trim().toLowerCase();
    const index=names.findIndex(name=>name?.toLowerCase()===requested);
    if(index<0||names.findLastIndex(name=>name?.toLowerCase()===requested)!==index)
      return "Use an exact, unique part name from the photo review.";
    const instruction=features?.partCapture?.[index]||captureStep(missing)||flat;
    const part=index===0?features:features.otherParts[index-1];
    return edgesOutsideAlignmentArea(part).length?instruction+" "+edgeAlignmentRetake:instruction;
  }
  const parts=project.assemblyEvidence?.pieces||[];
  let named;
  if(requestedPart){
    const matches=parts.filter(piece=>piece.name.toLowerCase()===requestedPart.trim().toLowerCase());
    if(matches.length!==1)return "Use an exact, unique part name from the assembly list.";
    [named]=matches;
  }
  const shapes=project.shapes||[];
  const part=named||(selected?parts.find(item=>item.outline===selected):null)||
    (!selected?parts.find(item=>item.openTrace||!item.outline||item.cutHold):null);
  const outline=named?named.outline:selected||part?.outline;
  const shape=shapes.find(item=>item.id===outline);
  const name=part?.name?part.name+". ":"";
  if(part?.openTrace)return partialEdgeCaptureStep(part);
  if(shape?.photoReliefSlitCenters?.length)
    return name+"Photograph the relief slit with the piece flat. Show the tip and the connection to the bare opening, with measured scale at the leather face.";
  if(shape?.photoPoseHold?.holeDiameterDifferenceMm)
    return name+"Photograph the same bare opening flat, with one backlit exposure and one showing the leather surface. Mark the full cut rim across two perpendicular axes with measured scale at the leather face. Check one bare diameter directly on the piece.";
  if(shape?.photoPoseHold?.slotRimDifferenceMm)
    return name+"Photograph the same bare slot in two flat views with both long rims and both ends visible. Put measured scale beside the slot at the leather face.";
  if(shape?.photoPoseHold?.unmatchedOpeningCenters)
    return name+"Photograph all bare openings in two flat views with scale marks at the leather face. Make sure the same openings are visible in both photos.";
  if(shape?.photoPoseHold){
    const retry="Take a new flat photo with the entire cut edge and the same four points. Raise the measured marks along both axes to the level of the leather face. Check an independently measured span on the piece itself.";
    return name+(shape.photoPoseHold.outlineBoundsMm?
      "Compare the disputed edge in the two photos. ":
      "Confirm both photos show the same piece and mark the four points in the same order. ")+retry;
  }
  if(shape?.photoRulerHold)
    return name+"Retake the photo with a measured ruler span beside the cut edge, in the same plane as the leather.";
  if(shape?.photoEdgeColorSpreadMm>photoPoseTolerance)
    return name+"Retake the whole piece overhead on a plain contrasting surface with even light. Trace the full cut edge and include measured marks in both axes.";
  const assigned=shape?owned.pieceIndex(project,shape.id)?.marks||[]:[];
  const needsBareRims=Boolean(shape?.uncertainRimIndices?.length||
    shape?.photoCenters?.some(center=>!assigned.includes(center.mark)));
  const interiorSlits=Boolean(shape?.photoSlits?.length);
  const edgeSlits=Boolean(shape?.photoEdgeSlits?.length);
  const slitDetail=interiorSlits&&edgeSlits?"the slit tips and the mouths at the cut edge":
    edgeSlits?"each slit mouth at the cut edge and its inner tip":interiorSlits?"both tips of every slit":"";
  const grids=[shape?.photoGrid,...(shape?.photoJoin?.gridChecks||[])];
  if(grids.some(grid=>grid?.unbracketedPoints||grid?.gridGapSamples||grid?.heldOutMaxMm>photoPoseTolerance)){
    const exposed=[slitDetail,needsBareRims?"the bare hole rims":""].filter(Boolean).join(" and ");
    return name+"Retake the flat photo with measured grid marks around the entire cut edge and across both axes."+
      (exposed?" Leave "+exposed+" visible in that shot.":"");
  }
  const cards=[shape?.photoReference,...(shape?.photoJoin?.cardChecks||[])];
  if(cards.some(card=>card&&!card.printedSpansMm))
    return name+"Measure both printed check lines on the reference card and enter their actual lengths before retracing.";
  if(slitDetail){
    return name+"Take an overhead photo of the same piece lying flat. Show "+slitDetail+
      (needsBareRims?" and the bare hole rims with hardware removed":"")+
      ", with measured marks around these features in the leather plane.";
  }
  if(needsBareRims)
    return name+"Photograph the bare hole rims from overhead with the leather flat. Use an unobstructed view of each full rim and put measured marks beside the holes in the leather plane to check their diameters."+
      (shape?.uncertainRimIndices?.length?" For the orange rims, add a second photo with light behind the openings to show the cut edge.":"");
  const held=part?.cutHold||(part&&!part.outline)||shape?.origin==="projected-photo-draft";
  const checkedCard=cards.some(card=>card?.diagonalCheck);
  const notes=checkedCard?part?.missing?.filter(note=>note!==collectedScaleRequest&&note!==collectedHiddenEdgesRequest):
    part?.missing;
  const savedStep=held?captureStep(notes):null;
  if(savedStep)return name+savedStep;
  const calibrated=cards.some(card=>card?.printedSpansMm)||grids.some(Boolean);
  if(shape?.origin==="measured-photo-draft"&&calibrated)
    return name+"Take a new overhead photo of the same flat piece after rotating it. Show the entire edge and bare openings, and raise the measured marks around the piece to the level of the leather face. Check an independently measured span on the piece itself.";
  if(held)return name+flat;
  if(shape?.photoEdgeSuggested&&calibrated)
    return name+"Trace the full cut edge on the current flat photo to check the suggested outline.";
  return name+flat;
}

function photoCutEvidence(project) {
  const unscaled=project.unit==="px";
  const review=project.photoReview;
  const assembly=project.assemblyEvidence;
  const features=review?.features;
  const parts=assembly?.pieces||[];
  const photoShapes=project.shapes.filter(shape=>shape.origin==="measured-photo-draft"||shape.origin==="projected-photo-draft");
  if(!unscaled&&!assembly&&!photoShapes.length){
    if(project.finishedPhoto||project.sourceKind==="finished-product-hypothesis")
      return "Start with a flat photo of each actual piece. Include the entire cut edge, bare openings, and perpendicular measured spans at the leather surface. For each hidden join, capture the meeting edges just before fastening.";
    return "Open a photo review or add an assembly part to check its capture requirements.";
  }

  const names=unscaled?[features?.outlineLabel,...(features?.otherParts||[]).map(part=>part.label)]:parts.map(part=>part.name);
  const lines=unscaled?["Physical scale is unverified. Use measured spans in both directions at the leather surface."]:[];
  if(unscaled){
    const planeNotice=photoPlaneNotice(review.scalePlane);
    if(planeNotice)lines.push(planeNotice);
    const coverage=photoAlignmentCoverage(review);
    if(coverage)lines.push(coverage);
    const edgeAlignment=observedEdgeAlignmentNotice(features);
    if(edgeAlignment)lines.push(edgeAlignment);
    const alignment=leatherAlignmentNotice(review.comparison);
    if(alignment)lines.push(alignment);
    const partCapture=features?.partCapture||[];
    for(const [index,request] of partCapture.entries())lines.push(names[index]+". "+request);
    const extraCapture=review.missing.filter(note=>isCaptureInstruction(note)&&!partCapture.includes(note));
    if(!partCapture.length&&!extraCapture.length)extraCapture.push(nextPhotoInstruction(project,null));
    lines.push(...extraCapture);
    if(features?.projectedOpenings?.length)
      lines.push("Verify every estimated opening against its full bare cut edge before making a template.");
    for(const [index,part] of [features,...(features?.otherParts||[])].entries()){
      for(const center of part?.reliefSlitCenters||[])
        lines.push((names[index]||"Traced piece")+" opening "+(center+1)+
          " has an observed relief slit. Photograph its tip and connection to the bare rim with scale at the leather face.");
      for(const edge of part?.inferredEdges||[]){
        lines.push("Unverified edge for "+(names[index]||"the traced piece")+". "+edge.label+". "+edge.basis);
      }
    }
  }else{
    for(const part of parts){
      if(!part.cutHold&&!part.openTrace&&part.outline)continue;
      const step=nextPhotoInstruction(project,part.outline,part.name);
      lines.push(step.startsWith(part.name+". ")?step:part.name+". "+step);
    }
    for(const shape of photoShapes){
      if(parts.some(part=>part.outline===shape.id&&(part.cutHold||part.openTrace)))continue;
      try{
        owned.requireCutEvidence(project,shape.id);
        const confirmed=owned.pieceIndex(project,shape.id);
        if(shape.photoCenters?.some(center=>!confirmed?.marks.includes(center.mark)))
          lines.push(nextPhotoInstruction(project,shape.id));
        if(!confirmed)lines.push("Confirm the traced piece and its marks before printing.");
      }catch(error){lines.push(error.message);}
    }
    if(!lines.length)lines.push("Check the full cut edges, openings and physical print scale before cutting the draft.");
  }

  lines.push(...assemblyJoinLines(unscaled ? features : assembly, names, undefined, false));
  return [...new Set(lines)].join("\n");
}

if (typeof module !== "undefined") module.exports = { bounds, propose, traceToMillimetres, draftSvg, pairedDraftSvg, paperTemplate, joinPhotoArcs, comparePhotoLandmarks, comparePhotoOutlines, compareLongPhotoSlots, compareMarkedPhotoCenters, compareUnscaledPhotoPair, readPhotoGrid, measureGridHole, nextPhotoInstruction, foldPhotoPreview,
  confirmPiece:(p,id,marks)=>owned.makePiece(p,id,marks,checkTrace) };
if (typeof document !== "undefined") {
  const by = id => document.getElementById(id);
  const svg = by("canvas"), ns="http://www.w3.org/2000/svg";
  let project={version:1,unit:"mm",name:"New pattern",shapes:[],labels:[]};
  let selected=null, preview=null, photo=null, mode="", history=[], edited=false, reference=null, pendingMarks=null;
  let savedProjectStamp=JSON.stringify(project), latestProjectImport=0;
  const recovery=[];
  let photoRequest=0, gridRequest=0, reviewGridRequest=0, finishedPhotoRequest=0;
  let reviewCard=null, reviewCardRequest=0;
  const maxFinishedPhotoLength=2_000_000;
  function validFinishedPhoto(value){
    return value===undefined || (typeof value==="string" && value.length<=maxFinishedPhotoLength &&
      /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(value));
  }
  let firstPhotoPose=null;
  let firstPixelView=null;
  let lastCaptureCheck=null;
  const photoPoseFailures=new Map();
  const photoRulerFailures=new Map();
  const photoPoseRetake="Retake the photo with the leather flat in the scale plane and all four points exposed.";
  const photoPoseDraftNotice="Cut export is on hold. "+photoPoseRetake;
  const diameterDraftNotice="Cut export is on hold. The two views disagree on a measured opening diameter.";
  const slotDraftNotice="Cut export is on hold. The two views disagree on the measured slot rims.";
  const openingCenterDraftNotice="Cut export is on hold. Some opening centers in each view have no matching center in the other.";
  const poseDraftNotice=hold=>hold.holeDiameterDifferenceMm?diameterDraftNotice:
    hold.slotRimDifferenceMm?slotDraftNotice:
    hold.unmatchedOpeningCenters?openingCenterDraftNotice:photoPoseDraftNotice;
  const rulerReference=check=>check.referenceKind==="printed-reference"?"printed reference":"grid";
  const rulerDraftNotice=check=>"Cut export is on hold. The independent ruler disagrees with the "+rulerReference(check)+".";
  async function photoHash(file){
    const digest=await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
    return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");
  }
  function confirmDifferentPhoto(first, second){
    const retry="Choose a different photo of the same piece. Take a new photo from another position.";
    if(first.hash===second.hash)throw Error(retry);
    const a=first.image, b=second.image;
    const width=a.naturalWidth, height=a.naturalHeight;
    if(width!==b.naturalWidth||height!==b.naturalHeight)return;
    const canvas=document.createElement("canvas");
    const tileSize=512;
    const context=canvas.getContext("2d",{willReadFrequently:true});
    for(let y=0;y<height;y+=tileSize){
      for(let x=0;x<width;x+=tileSize){
        canvas.width=Math.min(tileSize,width-x);
        canvas.height=Math.min(tileSize,height-y);
        const read=image=>{
          context.clearRect(0,0,canvas.width,canvas.height);
          context.drawImage(image,x,y,canvas.width,canvas.height,0,0,canvas.width,canvas.height);
          return context.getImageData(0,0,canvas.width,canvas.height).data;
        };
        const firstPixels=read(a), secondPixels=read(b);
        if(firstPixels.some((value,index)=>value!==secondPixels[index]))return;
      }
    }
    throw Error(retry);
  }
  function checkPhotoPair(first, second){
    confirmDifferentPhoto(first,second);
    if(!localDxf)return Promise.resolve();
    const key=[first.hash,second.hash].sort().join(":");
    if(lastCaptureCheck?.key===key)return lastCaptureCheck.result;
    const length=new DataView(new ArrayBuffer(4));
    length.setUint32(0,first.file.size);
    const body=new Blob([length.buffer,first.file,second.file],{type:"application/octet-stream"});
    const result=(async()=>{
      let response, report;
      try {
        response=await fetch("/check-photo-pair",{method:"POST",body});
        report=await response.json();
      } catch {
        throw Error("The local capture check is unavailable. Try comparing again.");
      }
      if(!response.ok||report.checked!==true)throw Error(report.error||"The local capture check could not confirm the photo pair.");
    })();
    lastCaptureCheck={key,result};
    result.catch(()=>{if(lastCaptureCheck?.result===result)lastCaptureCheck=null;});
    return result;
  }
  function applyPhotoHolds(item){
    if(!item?.photoSourceHashes)return;
    for(const hash of item.photoSourceHashes){
      if(!item.photoPoseHold && photoPoseFailures.has(hash))item.photoPoseHold=photoPoseFailures.get(hash);
      if(!item.photoRulerHold && photoRulerFailures.has(hash))item.photoRulerHold=photoRulerFailures.get(hash);
    }
  }
  function applyKnownPhotoHolds(){
    const items=[...project.shapes,...(project.assemblyEvidence?.pieces||[]).map(piece=>piece.openTrace)];
    for(const item of items){
      const pose=item?.photoPoseHold;
      for(const hash of pose?.imageHashes||[]){
        if(!photoPoseFailures.has(hash))photoPoseFailures.set(hash,pose);
      }
      const check=item?.photoRulerHold;
      if(check && !photoRulerFailures.has(check.imageSha256))photoRulerFailures.set(check.imageSha256,check);
    }
    items.forEach(applyPhotoHolds);
  }
  let focusReview=false;
  let foldReview=null;
  const message = text => by("message").textContent=text;
  function recoveryControls(){
    const previous=recovery.at(-1);
    by("projectRecovery").hidden=!previous;
    by("projectRecoveryStatus").textContent=previous?
      recovery.length+" unsaved work "+(recovery.length===1?"copy":"copies")+
      " kept in this tab. Latest: "+previous.project.name+". Download or restore before closing the tab."+
      (previous.preview||previous.photo?" Restore to continue an unapplied preview or trace.":""):"";
  }
  function keepUnsavedWork(){
    if(JSON.stringify(project)===savedProjectStamp&&!preview&&!pendingMarks&&!photo)return false;
    recovery.push({project,selected,preview,pendingMarks,edited,reference,focusReview,
      stamp:savedProjectStamp,photo,mode});
    // The retained photo URL is owned by its recovery copy until restored.
    photo=null;
    return true;
  }
  function switchProject(next,options={}){
    keepUnsavedWork();
    project=next;reference=options.reference??null;selected=options.selected??null;
    history=[];preview=null;pendingMarks=null;focusReview=Boolean(options.focusReview);
    edited=Boolean(next.edited);clearPhoto();applyKnownPhotoHolds();
    savedProjectStamp=JSON.stringify(project);showFinishedPhoto();recoveryControls();draw();
  }
  by("restorePattern").onclick=()=>{
    const previous=recovery.pop();
    if(!previous)return;
    latestProjectImport++;
    keepUnsavedWork();clearPhoto();
    ({project,selected,preview,pendingMarks,edited,reference,focusReview,photo,mode}=previous);
    history=[];
    applyKnownPhotoHolds();savedProjectStamp=previous.stamp;showFinishedPhoto();recoveryControls();draw();
    message("Unsaved work restored. Save this project to keep it after closing the tab.");
  };
  by("downloadRecoveredPattern").onclick=()=>{
    const previous=recovery.at(-1);
    if(previous)download("leather-workbench-recovered.json",
      JSON.stringify({...previous.project,edited:previous.edited},null,2),"application/json");
  };
  function tag(name, attrs) {
    const element=document.createElementNS(ns,name);
    for (const [key,value] of Object.entries(attrs)) element.setAttribute(key,value);
    svg.append(element);
    return element;
  }
  function paint(shape, color, click) {
    const common={stroke:color,fill:"none","stroke-width":click?0.7:1.2,"pointer-events":click?"stroke":"none"};
    if (shape.kind==="circle") {
      const mark=tag("circle",{...common,cx:shape.cx,cy:shape.cy,r:shape.radius});
      if(click&&pendingMarks){
        mark.style.pointerEvents="all";
        mark.setAttribute("aria-label","Mark "+shape.id);
        mark.setAttribute("tabindex","0");
        mark.setAttribute("role","button");
        mark.setAttribute("data-focus-key","mark-"+shape.id);
        const toggle=()=>{
          if(pendingMarks.has(shape.id))pendingMarks.delete(shape.id);else pendingMarks.add(shape.id);
          draw();
        };
        mark.addEventListener("click",toggle);
        mark.addEventListener("keydown",e=>activateDrawingControl(e,mark,toggle));
      }
    }
    else {
      const path=tag("path",{...common,d:pathData(shape.points,shape.closed),tabindex:click?0:-1});
      if (click) {
        path.setAttribute("aria-label","Outline "+shape.id);
        path.setAttribute("role","button");
        path.setAttribute("data-focus-key","outline-"+shape.id);
        const select=()=>{selected=shape.id;preview=null;pendingMarks=null;message("");draw();};
        path.addEventListener("click",select);
        path.addEventListener("keydown",e=>activateDrawingControl(e,path,select));
      }
    }
  }
  function activateDrawingControl(event,element,action){
    if(!["Enter"," "].includes(event.key))return;
    event.preventDefault();
    const focusKey=element.getAttribute("data-focus-key");
    action();
    svg.querySelector('[data-focus-key="'+CSS.escape(focusKey)+'"]')?.focus({preventScroll:true});
  }
  function drawAssembly() {
    const evidence=project.assemblyEvidence;
    const pixel=project.unit==="px";
    const features=project.photoReview?.features;
    const photoJoins=(pixel?features?.photoJoins:evidence?.photoJoins)||[];
    const partNames=pixel?[features?.outlineLabel,...(features?.otherParts||[]).map(part=>part.label)]:
      (evidence?.pieces||[]).map(piece=>piece.name);
    const list=by("assemblyPieces");
    list.replaceChildren();
    by("addPart").hidden=pixel;
    by("assemblyNameControl").hidden=Boolean(evidence);
    by("assemblyDraftNotice").hidden=!evidence;
    const joins=(pixel?features?.observedJoins:evidence?.observedJoins)||[];
    by("assemblyPanel").hidden=pixel?!photoJoins.length&&!joins.length&&!features?.partCapture:
      !evidence&&project.shapes.length>0;
    const seamList=by("assemblySeamList");
    seamList.replaceChildren();
    by("assemblySeams").hidden=!joins.length&&!photoJoins.length;
    for(const join of joins){
      const row=document.createElement("li");
      const parts=document.createElement("strong");
      parts.textContent=join.pieces.map(index=>partNames[index]).join(" ↔ ");
      const note=document.createElement("small");
      note.textContent=join.note;
      row.append(parts,note);
      seamList.append(row);
    }
    for(const join of photoJoins){
      const row=document.createElement("li");
      row.dataset.photoJoin=join.support;
      const parts=document.createElement("strong");
      parts.textContent=join.ends.map(end=>photoJoinEndpointLabel(end,partNames)).join(" ↔ ");
      const note=document.createElement("small");
      const supportedText=join.ends.some(end=>end.attachment)?
        "Attachment methods supported by source evidence. ":"Supported by stage photos. ";
      note.textContent=(join.support==="supported"?supportedText:"Meeting layers unverified. ")+join.note;
      row.append(parts,note);
      seamList.append(row);
    }
    if(pixel&&features?.partCapture){
      for(const [index,request] of features.partCapture.entries()){
        const row=document.createElement("li");
        const label=document.createElement("strong");
        const detail=document.createElement("small");
        label.textContent=partNames[index];
        detail.textContent=request;
        row.append(label,detail);
        list.append(row);
      }
    }
    if(!evidence)return;
    for(const piece of evidence.pieces){
      const row=document.createElement("li");
      if(piece.outline){
        const button=document.createElement("button");
        button.textContent=piece.name;
        button.onclick=()=>{
          selected=piece.outline;preview=null;pendingMarks=null;
          focusReview=project.shapes.find(shape=>shape.id===selected)?.origin==="projected-photo-draft";
          clearPhoto();draw();by("selected").scrollIntoView({block:"nearest"});
        };
        row.append(button);
      }else{
        const label=document.createElement("strong");
        label.textContent=piece.name;
        if(piece.openTrace)label.textContent+=" · first edge saved";
        row.append(label);
      }
      if(piece.missing.length){
        const detail=document.createElement("small");
        detail.textContent=piece.missing.join(" ");
        row.append(detail);
      }
      if(piece.projectedReview){
        const detail=document.createElement("small");
        const count=piece.projectedReview.slotAxes.length;
        const transferred=piece.projectedReview.transferredEdges?.length;
        detail.textContent=count===0 ? "Visible edge runs" :
          (transferred?"Blue edge from the flat view · orange traces from other views":
          "Visible edge only")+" · "+count+(count===1?" observed slot axis":" observed slot axes");
        row.append(detail);
      }
      if(piece.cutHold){
        const status=document.createElement("small");
        status.textContent="Cut template on hold. "+piece.cutHold;
        row.append(status);
      }
      const poseHold=project.shapes.find(shape=>shape.id===piece.outline)?.photoPoseHold;
      if(poseHold){
        const status=document.createElement("small");
        status.textContent=poseDraftNotice(poseHold);
        row.append(status);
      }
      list.append(row);
    }
  }
  function draw() {
    if(reviewCard&&reviewCard.owner!==project)dropReviewCard();
    if(foldReview&&foldReview.owner!==project)foldReview=null;
    drawAssembly();
    by("coordinateEntry").hidden=!(photo||reviewCard||foldReview);
    syncPhotoExplorer();
    by("photoPartControl").hidden=!photo || !project.assemblyEvidence;
    by("partialPhotoControls").hidden=by("photoPartControl").hidden;
    by("forgetPartialPhoto").hidden=!chosenPhotoPart()?.openTrace;
    svg.replaceChildren();
    by("photoBox").hidden=!photo;
    by("apply").disabled=!preview;
    by("discard").disabled=!preview&&!foldReview;
    by("title").textContent=project.name;
    const pixelReview=project.unit==="px";
    by("workbenchMode").textContent=pixelReview
      ?"Photo review · pixels · cutting on hold"
      :"Private bench pilot · millimetres · draft output";
    by("reviewLegend").hidden=!pixelReview;
    const patternLegend=by("patternLegend");
    patternLegend.hidden=pixelReview;
    patternLegend.textContent=project.assemblyEvidence?.pieces.some(piece=>piece.projectedReview)
      ? "Dashed lines show observed edges. Select a part to inspect its marks."
      : "Blue shows your selection. Orange shows the proposed geometry.";
    by("newFromPhotoReview").hidden=!pixelReview;
    by("reviewGridControl").hidden=!canCalibrateReview(project);
    by("reviewCardPanel").hidden=!canOpenReviewPhoto(project);
    const composite=Boolean(project.photoReview?.composite);
    by("reviewCardSourceHeading").textContent=composite?"Inspect the composite view":"Inspect the source photo";
    by("reviewCardSourceLabel").textContent=composite?"Reopen the composite image":"Reopen the original photo";
    by("reviewCardMeasureControls").hidden=!canCalibrateReview(project);
    by("reviewCardMarks").hidden=!reviewCard;
    by("applyReviewCard").disabled=reviewCard?.points.length!==8;
    by("reviewTagScale").hidden=!localDxf||!canCalibrateReview(project);
    by("applyReviewTagScale").disabled=reviewCard?.rulerPoints.length!==4;
    by("confirmMarks").disabled=pendingMarks===null;
    by("suggestMarks").disabled=pendingMarks===null;
    const ownedPiece=owned.pieceIndex(project,selected);
    const outline=project.shapes.find(shape=>shape.id===selected);
    const reviewZoom=by("reviewZoom");
    reviewZoom.hidden=Boolean(photo)||outline?.origin!=="projected-photo-draft"||project.shapes.length<2;
    reviewZoom.textContent=focusReview?"Show full assembly":"Focus selected piece";
    const unknown=outline?unmeasuredCenters(outline).length:0;
    by("markStatus").textContent=pendingMarks?pendingMarks.size+" marks selected":
      (ownedPiece?.marks.length??0)+" confirmed marks · "+(ownedPiece?.paths?.length??0)+" interior paths"+
      (unknown?" · "+unknown+" holes need diameters":"");
    const zoomSize=reviewCard?.zoom?project.photoReview.imageSize:photo?.zoom?[photo.w,photo.h]:null;
    const zoomWidth=zoomSize?Math.min(6000,zoomSize[0]*2):0;
    svg.style.width=zoomSize?zoomWidth+"px":"";
    svg.style.height=zoomSize?zoomWidth*zoomSize[1]/zoomSize[0]+"px":"";
    by("zoomReviewCard").textContent=reviewCard?.zoom?"Fit photo":
      canCalibrateReview(project)?"Zoom for marking":"Zoom source photo";
    if(pixelReview){
      const {outline,rimPoints=[],missing,comparison,features,partialOutline}=project.photoReview;
      const coverage=photoAlignmentCoverage(project.photoReview);
      const otherParts=features?.otherParts||[];
      const tracedParts=[{outline,label:features?.outlineLabel,openingCenters:features?.openingCenters||[],
        openingRims:features?.openingRims||[],uncertainRimIndices:features?.uncertainRimIndices||[],
        reliefSlitCenters:features?.reliefSlitCenters||[],
        stitchPaths:features?.stitchPaths||[],insertSeams:features?.insertSeams||[],
        edgeCheckSpans:features?.edgeCheckSpans||[],
        partialOutline,visibleEdges:features?.visibleEdges||[],
        inferredEdges:features?.inferredEdges||[],preCutMarks:features?.preCutMarks||[]},...otherParts];
      const reflected=foldReview?.preview?.reflected||[];
      const imageFrame=reviewCard?[[0,0],project.photoReview.imageSize]:[];
      const extent=bounds(tracedParts.flatMap(part=>part.outline.concat(
        (part.visibleEdges||[]).flatMap(edge=>edge.alignmentAreaPx||[]),
        (part.edgeCheckSpans||[]).flatMap(span=>span.points))).concat(rimPoints,reflected,imageFrame));
      const pad=Math.max(extent.width,extent.height)*.04;
      svg.setAttribute("viewBox",(reviewCard&&!reflected.length?[0,0,...project.photoReview.imageSize]:
        [extent.x-pad,extent.y-pad,extent.width+2*pad,extent.height+2*pad]).join(" "));
      if(reviewCard){
        const [width,height]=project.photoReview.imageSize;
        tag("image",{href:reviewCard.url,width,height});
      }
      if(coverage)tag("path",{d:pathData(comparison.alignmentAreaPx,true),fill:"none",stroke:"#526b2b",
        "stroke-width":1.5,"stroke-dasharray":"5 4","vector-effect":"non-scaling-stroke",
        "data-review-alignment-area":"",role:"img","aria-label":"Area surrounded by alignment marks"});
      for(const part of tracedParts.filter(part=>!part.partialOutline)){
        const attributes=part.label?{role:"img","aria-label":part.label}:{};
        tag("path",{d:pathData(part.outline,true),fill:"none",stroke:"#146ac4","stroke-width":2,
          "vector-effect":"non-scaling-stroke","data-review-projected-outline":"",...attributes});
      }
      if(comparison)tag("path",{d:pathData(rimPoints,true),fill:"none",stroke:"#a94c08","stroke-width":1.6,
        "stroke-dasharray":"4 3","vector-effect":"non-scaling-stroke","data-review-observed-outline":""});
      if(reflected.length){
        tag("path",{d:pathData(reflected,true),fill:"none",stroke:"#8c499d","stroke-width":2,
          "stroke-dasharray":"3 4","vector-effect":"non-scaling-stroke","data-review-fold-preview":"",
          role:"img","aria-label":"Inferred mirrored outline"});
        tag("path",{d:pathData(foldReview.preview.axis,false),fill:"none",stroke:"#197246","stroke-width":2,
          "vector-effect":"non-scaling-stroke","data-review-fold-axis":"","aria-label":"Marked fold edge"});
      }
      if(foldReview?.marks.length===1&&!reflected.length){
        const [[cx,cy]]=foldReview.marks;
        tag("circle",{cx,cy,r:pad*.12,fill:"#197246","data-review-fold-point":""});
      }
      const step=Math.max(1,Math.ceil(rimPoints.length/120));
      for(const [cx,cy] of rimPoints.filter((_,i)=>i%step===0))
        tag("circle",{cx,cy,r:pad*.09,fill:"#a94c08","data-review-rim-point":""});
      const visibleEdgeCount=tracedParts.reduce((count,part)=>count+(part.visibleEdges?.length||0),0);
      const inferredEdgeCount=tracedParts.reduce((count,part)=>count+(part.inferredEdges?.length||0),0);
      const projectedOpenings=features?.projectedOpenings||[];
      for(const [index,path] of projectedOpenings.entries())
        tag("path",{d:pathData(path,true),fill:"none",stroke:"#8c499d","stroke-width":2,
          "stroke-dasharray":"3 4","vector-effect":"non-scaling-stroke",
          "data-review-projected-opening":"",role:"img","aria-label":"Estimated opening "+(index+1)});
      if(features){
        for(const [[x1,y1],[x2,y2]] of features.slitAxes)
          tag("line",{x1,y1,x2,y2,stroke:"#744b94","stroke-width":1.7,
            "vector-effect":"non-scaling-stroke","data-review-slit-axis":""});
        for(const part of tracedParts)
          for(const path of part.stitchPaths||[])
            tag("path",{d:pathData(path,false),fill:"none",stroke:"#526b2b","stroke-width":1.7,
              "stroke-dasharray":"2 3","vector-effect":"non-scaling-stroke","data-review-stitch-path":"",
              role:"img","aria-label":"Observed stitching"});
        for(const part of tracedParts)
          for(const path of part.insertSeams||[])
            tag("path",{d:pathData(path,true),fill:"none",stroke:"#0f746e","stroke-width":1.8,
              "stroke-dasharray":"6 3","vector-effect":"non-scaling-stroke","data-review-insert-seam":"",
              role:"img","aria-label":"Visible insert seam"});
        for(const part of tracedParts)
          for(const [index,{label,points:[[x1,y1],[x2,y2]]}] of (part.edgeCheckSpans||[]).entries()){
            const span=tag("line",{x1,y1,x2,y2,stroke:"#982250","stroke-width":2,
              "stroke-dasharray":"5 3","vector-effect":"non-scaling-stroke",
              "data-review-edge-check-span":"",role:"img","aria-label":label});
            const title=document.createElementNS(ns,"title");
            title.textContent=label;
            span.append(title);
            const [left,right]=x1<x2?[[x1,y1],[x2,y2]]:[[x2,y2],[x1,y1]];
            const onLeft=index%2===1;
            const [x,y]=onLeft?left:right;
            tag("text",{x:x+(onLeft?-1:1)*pad*.13,y,fill:"#982250","font-size":pad*.44,stroke:"white",
              "text-anchor":onLeft?"end":"start",
              "stroke-width":pad*.035,"paint-order":"stroke","pointer-events":"none"}).textContent=label;
          }
        for(const part of tracedParts)
          for(const [index,[cx,cy]] of part.openingCenters.entries()){
            tag("circle",{cx,cy,r:pad*.13,fill:"none",stroke:"#a94c08","stroke-width":1.7,
              "vector-effect":"non-scaling-stroke","data-review-opening-center":""});
            if(part.reliefSlitCenters?.includes(index)){
              const label=(part.label||"Traced piece")+" opening "+(index+1)+" has an observed relief slit.";
              const indicator=tag("circle",{cx,cy,r:pad*.24,fill:"none",stroke:"#744b94",
                "stroke-width":1.5,"stroke-dasharray":"2 2","vector-effect":"non-scaling-stroke",
                "data-review-relief-slit":index+1,role:"img","aria-label":label});
              const title=document.createElementNS(ns,"title");
              title.textContent=label+" Slit dimensions need a flat view.";
              indicator.append(title);
            }
            if(features.photoJoins?.length)
              tag("text",{x:cx+pad*.18,y:cy-pad*.1,fill:"#a94c08","font-size":pad*.22,
                "pointer-events":"none","data-review-opening-number":""}).textContent=index+1;
          }
        for(const part of tracedParts)
          for(const [x,y] of part.preCutMarks||[]){
            const r=pad*.13;
            tag("path",{d:"M"+(x-r)+" "+y+"h"+2*r+" M"+x+" "+(y-r)+"v"+2*r,
              stroke:"#875821","stroke-width":1.8,"vector-effect":"non-scaling-stroke",
              "data-review-pre-cut-mark":"",role:"img","aria-label":part.label+" pre-cut mark"});
          }
        for(const part of tracedParts)
          for(const [index,rim] of (part.openingRims||[]).entries()){
            const uncertain=part.uncertainRimIndices?.includes(index);
            tag("path",{d:pathData(rim,true),fill:"none",stroke:"#a94c08","stroke-width":1.7,
              "stroke-dasharray":uncertain?"4 3":"none",
              "vector-effect":"non-scaling-stroke","data-review-opening-rim":"",
              role:"img","aria-label":(part.label||"Traced piece")+" opening "+(index+1)+
                (uncertain?" (through-cut unverified)":"")});
          }
        for(const part of tracedParts){
          for(const {label,points,alignmentAreaPx} of part.visibleEdges||[]){
            if(alignmentAreaPx)tag("path",{d:pathData(alignmentAreaPx,true),fill:"none",stroke:"#526b2b",
              "stroke-width":1.5,"stroke-dasharray":"5 4","vector-effect":"non-scaling-stroke",
              "data-review-edge-alignment-area":"",role:"img","aria-label":"Alignment marks for "+label});
            const edge=tag("path",{d:pathData(points,false),fill:"none",stroke:"#197246","stroke-width":1.8,
              "stroke-dasharray":"5 4","vector-effect":"non-scaling-stroke","data-review-visible-edge":"",
              "data-review-edge-part":part.label||"",role:"img","aria-label":label});
            const title=document.createElementNS("http://www.w3.org/2000/svg","title");
            title.textContent=label;
            edge.append(title);
          }
          for(const {label,points,basis} of part.inferredEdges||[]){
            const edge=tag("path",{d:pathData(points,false),fill:"none",stroke:"#8c499d","stroke-width":2.2,
              "stroke-dasharray":"2 5","vector-effect":"non-scaling-stroke","data-review-inferred-edge":"",
              "data-review-edge-part":part.label||"",role:"img","aria-label":label+" (unverified)"});
            const title=document.createElementNS("http://www.w3.org/2000/svg","title");
            title.textContent=label+" (unverified). "+basis;
            edge.append(title);
          }
        }
      }
      const openingCount=tracedParts.reduce((count,part)=>count+part.openingCenters.length,0);
      const rimCount=tracedParts.reduce((count,part)=>count+(part.openingRims?.length||0),0);
      const stitchCount=tracedParts.reduce((count,part)=>count+(part.stitchPaths?.length||0),0);
      const insertCount=tracedParts.reduce((count,part)=>count+(part.insertSeams?.length||0),0);
      const edgeCheckCount=tracedParts.reduce((count,part)=>count+(part.edgeCheckSpans?.length||0),0);
      const hasPreCutMarks=tracedParts.some(part=>part.preCutMarks?.length);
      const hotspots=comparison?.edgeHotspotsPx;
      if(hotspots){
        const [[x1,y1],[x2,y2]]=hotspots;
        tag("line",{x1,y1,x2,y2,stroke:"#982250","stroke-width":1.5,
          "vector-effect":"non-scaling-stroke","data-review-edge-gap":""});
        for(const [cx,cy] of hotspots)
          tag("circle",{cx,cy,r:pad*.16,fill:"none",stroke:"#982250","stroke-width":1.5,
            "vector-effect":"non-scaling-stroke","data-review-edge-hotspot":""});
      }
      if(reviewCard)for(const [index,[x,y]] of reviewCard.points.entries()){
        const r=Math.max(...project.photoReview.imageSize)*.004;
        tag("circle",{cx:x,cy:y,r,fill:index<4?"#146ac4":"#a94c08",stroke:"white",
          "pointer-events":"none","data-review-scale-point":index+1});
      }
      if(reviewCard)for(const [index,[x,y]] of reviewCard.rulerPoints.entries()){
        const r=Math.max(...project.photoReview.imageSize)*.004;
        tag("circle",{cx:x,cy:y,r,fill:"#a94c08",stroke:"white",
          "pointer-events":"none","data-review-ruler-point":index+1});
      }
      by("reviewLegend").textContent=features
        ?[partialOutline?(otherParts.some(part=>!part.partialOutline)?
          "Blue shows complete traces. Green dashes show open observations.":inferredEdgeCount?
            "Green dashes show observed edges.":"Only the observed edges are shown."):otherParts.length?
          "Blue shows the traced part outlines.":"Blue shows the traced edge.",
          visibleEdgeCount&&!partialOutline&&"Green dashed lines show separately observed edges.",
          inferredEdgeCount&&"Purple dots show unverified edge estimates.",
          projectedOpenings.length&&"Purple dashes show estimated openings from an assembled view.",
          features.slitAxes.length&&"Purple lines mark observed slit paths. Verify both ends before cutting.",
          stitchCount&&"Olive dotted lines mark observed stitching.",
          insertCount&&"Teal dashes mark the seams around visible inserts.",
          edgeCheckCount&&"Magenta spans show where to measure the width.",
          hasPreCutMarks&&"Brown crosses show marks before the final cut. Photograph the finished openings before tracing them.",
          openingCount&&"Orange rings mark opening centers.",
          rimCount&&"Orange outlines show traced opening rims.",
          tracedParts.some(part=>part.uncertainRimIndices?.length)&&"Dashed rims need a bare or backlit view."].filter(Boolean).join(" ")
        :"Blue shows the projected outline. Orange shows the checked edge in the second photo."+
          (coverage?" Green dashes enclose the alignment marks.":"")+
          (hotspots?" The purple rings mark the largest measured gap.":"");
      by("summary").textContent=(features
        ?[partialOutline&&"Partial outline",otherParts.length&&tracedParts.map(part=>part.label).join(", "),
          visibleEdgeCount&&visibleEdgeCount+" observed edges",
          inferredEdgeCount&&inferredEdgeCount+(inferredEdgeCount===1?" unverified edge estimate":" unverified edge estimates"),
          projectedOpenings.length&&projectedOpenings.length+(projectedOpenings.length===1?" estimated opening":" estimated openings"),
          features.slitAxes.length&&features.slitAxes.length+" slit axes",
          stitchCount&&stitchCount+(stitchCount===1?" stitch trace":" stitch traces"),
          insertCount&&insertCount+(insertCount===1?" insert seam":" insert seams"),
          edgeCheckCount&&edgeCheckCount+(edgeCheckCount===1?" width check":" width checks"),
          openingCount&&openingCount+" opening centers",
          rimCount&&rimCount+(rimCount===1?" opening rim":" opening rims"),
          "photo pixels"].filter(Boolean).join(" · ")
        :(comparison?.oppositeFace?"Front-to-back comparison in pixels":"Photo comparison in pixels"))+(comparison?
        ". Check points 5 and 6 miss by "+comparison.heldLandmarksPx.map(n=>n.toFixed(1)).join(" and ")+
        " px. Largest edge difference is "+comparison.edgeBoundsPx.map(n=>n.toFixed(1)).join("–")+" px.":"");
      if(reflected.length)by("reviewLegend").textContent+=
        " Green marks the fold. Purple dashes show the inferred back. Verify its edges and allow for the bend before cutting.";
      by("selected").textContent="Physical scale unverified";
      by("markStatus").textContent="";
      by("photoEvidenceWarning").textContent=[
        photoPlaneNotice(project.photoReview.scalePlane),
        coverage, observedEdgeAlignmentNotice(features), leatherAlignmentNotice(comparison), ...missing
      ].filter(Boolean).join(" ");
      return;
    }
    if (photo) {
      const planeNotice=photoPlaneNotice(photo.scalePlane);
      const offPlane=Boolean(planeNotice);
      by("photoOffPlane").checked=offPlane;
      by("photoStackedControl").hidden=!offPlane;
      by("photoStacked").checked=photo.scalePlane==="stacked";
      for(const id of ["cal","cal4","photoCard","photoGrid","checkPhotoRuler","comparePhotoPose",
        "photoHole","photoHoleDiameter","usePartialPhoto","finish"])by(id).disabled=offPlane;
      by("photoEvidenceWarning").textContent=planeNotice;
      by("photoRulerControls").hidden=!photo.grid&&photo.checks?.length!==4;
      by("photoPrintControls").hidden=!photo.checks;
      by("comparePhotoPose").textContent=firstPhotoPose?"Compare with saved view":"Save as first comparison view";
      by("clearPhotoPose").hidden=!firstPhotoPose;
      by("measuredOppositeFaceControl").hidden=!firstPhotoPose;
      by("measuredOppositeFace").checked=photo.measuredOppositeFace===true;
      by("comparePhotoPixels").textContent=firstPixelView?"Open pixel review":"Save first photo for pixel review";
      by("oppositeFaceControl").hidden=!firstPixelView;
      by("oppositeFace").checked=photo.oppositeFace===true;
      by("pixelViewBaseline").textContent=firstPixelView?"First pixel view: "+firstPixelView.name:"";
      by("clearPixelView").hidden=!firstPixelView;
      by("photoPoseBaseline").textContent=firstPhotoPose?
        "First view: "+firstPhotoPose.name+(firstPhotoPose.edge?" · full edge recorded":" · landmarks only"):"";
      by("undoPhotoStitchRow").disabled=!photo.holes.some(hole=>hole.stitchRow);
      by("removePhotoCenter").disabled=!photo.holes.some(hole=>hole.centerOnly);
      by("suggestPhotoHoleCenters").disabled=!photo.assistedOutline;
      by("suggestPhotoColorCenters").hidden=!photo.assistedOutline||!photo.suggestedColorCenters?.length;
      by("suggestPhotoEdgeCenters").hidden=!photo.assistedOutline||!photo.suggestedEdgeCenters?.length;
      by("reviewPhotoOpenings").disabled=!photo.openingSuggestions?.length;
      by("reviewPhotoOpenings").textContent=photo.showOpeningSuggestions?
        "Hide unselected openings":"Review visible openings";
      const reviewParts=photo.reviewParts;
      const cutTrace=photo.interiorTrace;
      const stitchTrace=photo.stitchTrace;
      const insertTrace=photo.insertTrace;
      const pendingTrace=cutTrace||stitchTrace||insertTrace;
      const mayTraceCut=photo.points.length>=3&&!photo.assistedOutline&&!pendingTrace&&photo.interiorCuts.length<64;
      by("tracePhotoSlit").disabled=by("tracePhotoSlot").disabled=!mayTraceCut;
      by("savePhotoCut").hidden=!cutTrace;
      by("savePhotoCut").disabled=!cutTrace||cutTrace.points.length<(cutTrace.closed?3:2);
      by("removePhotoCut").hidden=!cutTrace&&!photo.interiorCuts.length;
      by("tracePhotoStitch").disabled=photo.points.length<3||Boolean(pendingTrace)||photo.stitchPaths.length>=64;
      by("savePhotoStitch").hidden=!stitchTrace;
      by("savePhotoStitch").disabled=!stitchTrace||stitchTrace.length<2;
      by("removePhotoStitch").hidden=!stitchTrace&&!photo.stitchPaths.length;
      by("tracePhotoInsertSeam").disabled=photo.points.length<3||Boolean(pendingTrace)||photo.insertSeams.length>=64;
      by("keepPhotoInsertSeam").hidden=!insertTrace;
      by("keepPhotoInsertSeam").disabled=!insertTrace||insertTrace.length<3;
      by("removePhotoInsertSeam").hidden=!insertTrace&&!photo.insertSeams.length;
      by("addPhotoReviewPiece").disabled=photo.points.length<3||reviewParts.length>=32;
      by("removePhotoReviewPiece").disabled=reviewParts.length===0;
      by("openCollectedPhotoReview").disabled=reviewParts.length===0;
      by("photoReviewCollectionStatus").textContent=reviewParts.length?
        reviewParts.map(part=>part.label).join(" · "):"";
      by("zoomPhoto").textContent=photo.zoom?"Fit photo":"Zoom for marking";
      svg.setAttribute("viewBox","0 0 "+photo.w+" "+photo.h);
      tag("image",{href:photo.url,width:photo.w,height:photo.h});
      for(const part of reviewParts)
        tag("path",{d:pathData(part.outline,true),fill:"none",stroke:"#2196fa","stroke-width":2,
          "vector-effect":"non-scaling-stroke","pointer-events":"none","data-collected-photo-piece":"",
          role:"img","aria-label":part.label});
      if(mode==="suggest-outline"&&photo.suggestionCorners.length===2){
        const [[x,y],[u,v]]=photo.suggestionCorners;
        tag("rect",{x:Math.min(x,u),y:Math.min(y,v),width:Math.abs(u-x),height:Math.abs(v-y),
          fill:"none",stroke:"#2196fa","stroke-dasharray":"5 4","vector-effect":"non-scaling-stroke",
          "pointer-events":"none"});
      }
      if(mode==="suggest-marked-edge"){
        for(const [cx,cy] of photo.suggestionCorners)
          tag("circle",{cx,cy,r:5,fill:"none",stroke:"#2196fa",
            "vector-effect":"non-scaling-stroke","pointer-events":"none"});
      }
      if (photo.points.length) tag("path",{d:pathData(photo.points,Boolean(photo.assistedOutline)),fill:"none",stroke:"#ff6d00","vector-effect":"non-scaling-stroke","stroke-width":2});
      for(const cut of [...photo.interiorCuts,...(cutTrace?.points.length?[cutTrace]:[])]){
        tag("path",{d:pathData(cut.points,cut!==cutTrace&&cut.closed),fill:"none",stroke:"#087b69",
          "vector-effect":"non-scaling-stroke","stroke-width":2,"pointer-events":"none",
          "data-traced-photo-cut":cut===cutTrace?"pending":cut.closed?"slot":"slit"});
      }
      const stitches=[...reviewParts.flatMap(part=>part.stitchPaths||[]),...photo.stitchPaths];
      if(stitchTrace?.length)stitches.push(stitchTrace);
      for(const path of stitches)
        tag("path",{d:pathData(path,false),fill:"none",stroke:"#526b2b","stroke-width":2,
          "stroke-dasharray":"2 3","vector-effect":"non-scaling-stroke","pointer-events":"none",
          "data-traced-photo-stitch":path===stitchTrace?"pending":"observed"});
      const insertSeams=[...reviewParts.flatMap(part=>part.insertSeams||[]),...photo.insertSeams];
      if(insertTrace?.length)insertSeams.push(insertTrace);
      for(const path of insertSeams)
        tag("path",{d:pathData(path,path!==insertTrace),fill:"none",stroke:"#0f746e","stroke-width":2,
          "stroke-dasharray":"6 3","vector-effect":"non-scaling-stroke","pointer-events":"none",
          "data-traced-photo-insert-seam":path===insertTrace?"pending":"observed"});
      for(const [index,path] of (photo.openingSuggestions||[]).entries()){
        const kept=photo.keptOpenings.has(index);
        const uncertain=photo.uncertainOpeningIndices?.has(index);
        const edgeConnection=photo.edgeConnectionIndices?.has(index);
        if(!photo.showOpeningSuggestions&&!kept)continue;
        const candidate=tag("path",{d:pathData(path,true),fill:kept?"#744b9444":"#744b9422",
          stroke:"#744b94","stroke-dasharray":kept&&!uncertain?"none":"4 3","stroke-width":2,
          "vector-effect":"non-scaling-stroke","data-suggested-photo-opening":index,
          tabindex:0,role:"button","aria-pressed":String(kept),
          "aria-label":(edgeConnection?"Possible connection to outer edge ":
            uncertain?"Dark rim candidate ":"Visible opening ")+(index+1)});
        const toggle=e=>{
          e.stopPropagation();
          if(kept)photo.keptOpenings.delete(index);else photo.keptOpenings.add(index);
          draw();
          by("canvas").querySelector('[data-suggested-photo-opening="'+index+'"]')?.focus();
          message(photo.keptOpenings.size+" visible openings kept for review.");
        };
        candidate.addEventListener("click",toggle);
        candidate.addEventListener("keydown",e=>{
          if(e.key==="Enter"||e.key===" "){e.preventDefault();toggle(e);}
        });
      }
      for(const [i,[x,y]] of photo.landmarks.entries()){
        const offset=Math.max(photo.w,photo.h)*.006;
        tag("circle",{cx:x,cy:y,r:offset*2/3,fill:"#e16506"});
        tag("text",{x:x+offset,y:y-offset,fill:"#e16506","font-size":offset*1.6,"stroke":"white",
          "stroke-width":offset*.16,"paint-order":"stroke","pointer-events":"none"}).textContent=i+1;
      }
      for(const [i,[x,y]] of photo.leatherChecks.entries()){
        const offset=Math.max(photo.w,photo.h)*.006;
        tag("circle",{cx:x,cy:y,r:offset*2/3,fill:"#197246"});
        tag("text",{x:x+offset,y:y-offset,fill:"#197246","font-size":offset*1.6,
          "pointer-events":"none"}).textContent=["A","B"][i];
      }
      for(const [x,y] of photo.marks) tag("circle",{cx:x,cy:y,r:Math.max(photo.w,photo.h)*0.005,fill:"#2196fa"});
      for(const [x,y] of photo.checks||[]) tag("circle",{cx:x,cy:y,r:Math.max(photo.w,photo.h)*0.004,fill:"#733d97"});
      for(const [x,y] of photo.rulerPoints||[])tag("circle",{cx:x,cy:y,r:Math.max(photo.w,photo.h)*.004,fill:"#197246"});
      for(const [cx,cy] of photo.holeRims)
        tag("circle",{cx,cy,r:Math.max(photo.w,photo.h)*0.002,fill:"#197246"});
      if(mode==="stitch-row"&&photo.rowStart){
        const [cx,cy]=photo.rowStart;
        tag("circle",{cx,cy,r:Math.max(photo.w,photo.h)*0.003,fill:"#197246"});
      }
      for(const mark of photo.holes)tag("circle",{cx:mark.point[0],cy:mark.point[1],
        r:Math.max(photo.w,photo.h)*0.004,fill:mark.stitchRow?"#744b94":"#197246"});
      const held=photoPoseFailures.get(photo.hash);
      const hotspot=held?.outlineHotspotsPx?.[held.imageHashes.indexOf(photo.hash)];
      const marker=by("photoHotspotStatus");
      const legends=[];
      if(hotspot&&hotspot[0]<=photo.w&&hotspot[1]<=photo.h){
        const [cx,cy]=hotspot;
        const r=Math.max(photo.w,photo.h)*.018;
        const attributes={cx,cy,r,fill:"none","vector-effect":"non-scaling-stroke","pointer-events":"none"};
        tag("circle",{...attributes,stroke:"white","stroke-width":5});
        tag("circle",{...attributes,stroke:"#b92030","stroke-width":2.5,"data-photo-outline-hotspot":""});
        legends.push("The red ring marks the strongest sampled cut-edge mismatch.");
      }
      const centerCheck=photo.centerCheck;
      if(centerCheck&&centerCheck.grid===photo.grid&&centerCheck.signature===photoPoseSignature(photo)){
        const r=Math.max(photo.w,photo.h)*.012;
        for(const kind of ["center","diameter"]){
          const positions=centerCheck[kind];
          if(!positions.length)continue;
          const name=kind==="center"?"Unmatched center mark":"Measured diameter differs";
          legends.push(kind==="center"?"Dashed purple rings mark unmatched centers in this photo.":
            "Solid purple rings mark differing measured diameters in this photo.");
          for(const [cx,cy] of positions){
            const ring={cx,cy,r,fill:"none","vector-effect":"non-scaling-stroke","pointer-events":"none"};
            tag("circle",{...ring,stroke:"white","stroke-width":4});
            tag("circle",{...ring,stroke:"#6835a1","stroke-width":2,
              "stroke-dasharray":kind==="center"?"4 3":"none",
              ["data-photo-"+kind+"-hotspot"]:"",role:"img","aria-label":name});
          }
        }
      }
      marker.hidden=!legends.length;
      marker.textContent=legends.join(" ");
      return;
    }
    const proposed=preview?(preview.changes||[preview]):[];
    const all=project.shapes.concat(proposed);
    const reviews=(project.assemblyEvidence?.pieces||[]).flatMap(piece=>piece.projectedReview?[piece.projectedReview]:[]);
    const points=all.flatMap(s=>s.points||[[s.cx-s.radius,s.cy-s.radius],[s.cx+s.radius,s.cy+s.radius]]);
    for(const {edge,slotAxes,transferredEdges=[]} of reviews){
      for(const path of [edge,...slotAxes,...transferredEdges]){
        for(const point of path)points.push(point);
      }
    }
    const b=focusReview&&!reviewZoom.hidden&&!preview?bounds(outline.points):
      points.length?bounds(points):{x:0,y:0,width:160,height:110};
    svg.setAttribute("viewBox",[b.x-12,b.y-12,b.width+24,b.height+24].join(" "));
    const confirmed=[...(ownedPiece?.marks||[]),...(ownedPiece?.paths||[])];
    for(const shape of project.shapes) paint(shape,shape.id===selected?"#146ac4":
      (pendingMarks?.has(shape.id)||(!pendingMarks&&confirmed.includes(shape.id)))?"#197246":
      shape.layer==="cut"?"#48332a":"#868078",shape.kind==="outline"||pendingMarks!==null);
    for(const {edge,slotAxes,transferredEdges=[]} of reviews){
      const drawObservation=(path,attribute,stroke,dash)=>tag("polyline",{
        [attribute]:"",points:path.map(point=>point.join(",")).join(" "),fill:"none",stroke,
        "stroke-width":1.8,"stroke-dasharray":dash,"vector-effect":"non-scaling-stroke","pointer-events":"none",
      });
      drawObservation(edge,"data-photo-visible-edge","#146ac4","6 3");
      for(const transfer of transferredEdges)drawObservation(transfer,"data-photo-transferred-edge","#a94c08","4 2");
      for(const axis of slotAxes)drawObservation(axis,"data-photo-slot-axis","#744b94","3 2");
    }
    if(outline?.photoCenters){
      const extent=bounds(outline.points);
      for(const [index,center] of outline.photoCenters.entries()){
        const x=extent.x+center.point[0], y=extent.y+center.point[1];
        if(outline.photoReliefSlitCenters?.includes(index))
          tag("circle",{cx:x,cy:y,r:2.8,fill:"none",stroke:"#744b94","stroke-width":.55,
            "stroke-dasharray":"1 1","data-photo-relief-slit":index+1,role:"img",
            "aria-label":"Opening "+(index+1)+" has an observed relief slit with unverified dimensions."});
        if(center.mark!==null)continue;
        tag("path",{d:"M"+(x-1.7)+" "+y+"h3.4M"+x+" "+(y-1.7)+"v3.4",
          stroke:"#744b94","stroke-width":.55,"pointer-events":"none"});
        tag("text",{x:x+2.4,y:y-1.1,fill:"#744b94","font-size":4,"pointer-events":"none",
          "data-photo-center":index+1}).textContent=index+1;
      }
    }
    if(outline?.photoOpenings||outline?.photoSlits||outline?.photoEdgeSlits||outline?.photoStitchPaths){
      const extent=bounds(outline.points);
      for(const [paths,closed,attribute] of [
        [outline.photoOpenings,true,"data-photo-opening"],
        [outline.photoSlits,false,"data-photo-slit"],
        [outline.photoEdgeSlits,false,"data-photo-edge-slit"],
        [outline.photoStitchPaths,false,"data-photo-stitch-path"]
      ]){
        for(const [index,path] of (paths||[]).entries()){
          const points=path.map(([x,y])=>[extent.x+x,extent.y+y]);
          const uncertain=attribute==="data-photo-opening"&&outline.uncertainRimIndices?.includes(index);
          tag("path",{d:pathData(points,closed),fill:"none",
            stroke:attribute==="data-photo-stitch-path"?"#526b2b":uncertain?"#a94c08":"#744b94",
            "stroke-width":.55,"stroke-dasharray":"1.5 1","pointer-events":"none",
            [attribute]:"",...(uncertain?{"data-unverified-through-cut":""}:{})});
        }
      }
    }
    for(const mark of project.reference||[])
      tag("path",{d:pathData(mark.points,true),fill:"#ac792f","fill-opacity":0.35,"pointer-events":"none"});
    for(const l of project.labels||[]) tag("text",{x:l.x,y:l.y,fill:"#40362e","font-size":11,"pointer-events":"none"}).textContent=l.text;
    for(const shape of proposed)paint(shape,"#dd650a",false);
    const s=project.shapes.find(x=>x.id===selected);
    const measure=s?bounds(s.points):null;
    by("summary").textContent=project.shapes.length+" marks and outlines"+(edited?" · edited draft":"");
    by("selected").textContent=s?(s.closed?"Outline ":"Open segment ")+s.id+" · "+
      dimensionText(measure,approximatePhotoScale(s))+
      (seam.pairFor(project,s.id)?" · linked":""):"Select an outline on the canvas";
    const gridWarnings=[];
    if(s?.photoEdgeSuggested)gridWarnings.push("Cut export is on hold for this suggested photo outline.");
    if(s?.photoTagScale)gridWarnings.push("Automatic scale markers and both ruler spans checked. Verify the bare cut and openings before cutting.");
    if(s?.photoEdgeColorSpreadMm>photoPoseTolerance)
      gridWarnings.push("Color-based outer edge traces differ locally by about "+s.photoEdgeColorSpreadMm.toFixed(2)+" mm.");
    if(s?.photoPoseHold)gridWarnings.push(s.photoPoseHold.outlineHotspotsPx?
      "Cut export is on hold. Open either photo used in the comparison to inspect the marked edge.":poseDraftNotice(s.photoPoseHold));
    if(s?.photoRulerHold)gridWarnings.push(rulerDraftNotice(s.photoRulerHold));
    if(approximatePhotoScale(s)&&s.origin==="measured-photo-draft")
      gridWarnings.push("Cut export is on hold. Measure both printed check lines, then retrace with those values.");
    for(const grid of [s?.photoGrid,...(s?.photoJoin?.gridChecks||[])]){
      if(grid?.unbracketedPoints)gridWarnings.push("Features extend beyond the measured grid.");
      if(grid?.gridGapSamples)gridWarnings.push("Cut export is on hold. Part of the trace is too far from measured grid points. Retake the photo with scale marks beside that edge.");
      if(finite(grid?.heldOutMaxMm)&&grid.heldOutMaxMm>.45)
        gridWarnings.push("A held-back grid point differs by "+grid.heldOutMaxMm.toFixed(2)+" mm.");
    }
    by("photoEvidenceWarning").textContent=[...new Set(gridWarnings)].join(" ");
  }
  by("reviewZoom").onclick=()=>{focusReview=!focusReview;draw();};
  by("addPart").onsubmit=e=>{
    e.preventDefault();
    if(project.unit==="px")return;
    const name=by("partName").value.trim(), assemblyName=by("assemblyName").value.trim();
    const evidence=project.assemblyEvidence;
    if(!name || (!evidence&&!assemblyName)){message("Enter an assembly name and a part name.");return;}
    if(!evidence&&project.shapes.length){message("Start an assembly from an empty pattern.");return;}
    if(evidence?.pieces.length>=12){message("An assembly can contain up to 12 parts.");return;}
    const missing=by("partMissing").value.trim()||
      "Review the full cut edge, scale and bare punch rims for this part.";
    history.push({project:clone(project),selected,edited});
    if(!evidence){
      project.name=assemblyName;
      project.sourceKind="calibrated-assembled-photo";
      project.assemblyEvidence={draftOnly:true,pieces:[]};
    }
    project.assemblyEvidence.pieces.push({name,outline:null,missing:[missing]});
    by("partName").value=by("partMissing").value="";
    edited=true;preview=null;
    updatePhotoParts();draw();message("Part added. Open a flat photo when its cut edges are visible.");
  };
  function updatePhotoParts(){
    if(!photo)return;
    const list=by("photoPart"), chosen=list.value;
    list.replaceChildren(new Option("Choose an unresolved part",""));
    project.assemblyEvidence?.pieces.forEach((piece,index)=>{
      if(piece.outline===null&&!piece.projectedReview)list.add(new Option(piece.name,String(index)));
    });
    if([...list.options].some(option=>option.value===chosen))list.value=chosen;
  }
  function validProjectedReview(piece) {
    const review=piece.projectedReview;
    if(review===undefined)return true;
    const point=p=>Array.isArray(p)&&p.length===2&&p.every(value=>finite(value)&&value>=0&&value<=250000);
    const openPath=path=>Array.isArray(path)&&path.length>=2&&path.every(point)&&
      path[0].some((value,i)=>value!==path.at(-1)[i])&&
      path.slice(1).every((p,i)=>p.some((value,j)=>value!==path[i][j]));
    if(!review||Object.keys(review).some(key=>!["edge","slotAxes","transferredEdges"].includes(key)))return false;
    const transfers=review.transferredEdges;
    return piece.outline===null&&piece.openTrace===undefined&&Boolean(piece.cutHold)&&
      piece.missing.some(item=>item.trim())&&(transfers===undefined||
        Array.isArray(transfers)&&transfers.length<=64&&transfers.every(openPath)&&
        transfers.reduce((sum,path)=>sum+path.length,0)<=8192)&&
      openPath(review.edge)&&review.edge.length<=8192&&
      Array.isArray(review.slotAxes)&&review.slotAxes.length<=2048&&
      review.slotAxes.every(axis=>openPath(axis)&&axis.length===2);
  }
  function validObservedJoins(joins, partCount) {
    return joins===undefined || (Array.isArray(joins)&&joins.length<=24&&joins.every(join=>
      join&&Array.isArray(join.pieces)&&join.pieces.length===2&&join.pieces[0]!==join.pieces[1]&&
      join.pieces.every(index=>Number.isInteger(index)&&index>=0&&index<partCount)&&
      typeof join.note==="string"&&join.note.trim().length>0&&join.note.length<=240));
  }
  function validPhotoJoins(joins, openingCounts) {
    function endpoint(end) {
      if(!end||!Number.isInteger(end.part)||end.part<0||end.part>=openingCounts.length)return false;
      if(end.attachment===undefined){
        return Object.keys(end).every(key=>["part","center"].includes(key))&&
          Number.isInteger(end.center)&&end.center>=0&&end.center<openingCounts[end.part];
      }
      return Object.keys(end).every(key=>["part","attachment","site"].includes(key))&&
        ["punched","sewn"].includes(end.attachment)&&
        typeof end.site==="string"&&end.site.trim().length>0&&end.site.length<=100;
    }
    function distinctEnds([first, second]) {
      return first.part!==second.part||(first.attachment&&second.attachment?
        first.site.trim().toLowerCase()!==second.site.trim().toLowerCase():
        first.center!==second.center);
    }
    return joins===undefined || (Array.isArray(joins)&&joins.length<=24&&joins.every(join=>
      join&&Object.keys(join).every(key=>["ends","support","note","sourceSha256s"].includes(key))&&
      ["supported","inferred"].includes(join.support)&&
      typeof join.note==="string"&&join.note.trim().length>0&&join.note.length<=200&&
      Array.isArray(join.sourceSha256s)&&join.sourceSha256s.length>=1&&join.sourceSha256s.length<=6&&
      new Set(join.sourceSha256s).size===join.sourceSha256s.length&&
      join.sourceSha256s.every(hash=>typeof hash==="string"&&/^[a-f0-9]{64}$/.test(hash))&&
      Array.isArray(join.ends)&&join.ends.length===2&&join.ends.every(endpoint)&&distinctEnds(join.ends)));
  }
  function validAssembly(p) {
    const evidence=p.assemblyEvidence;
    return evidence===undefined || (evidence?.draftOnly===true && Array.isArray(evidence.pieces) &&
      evidence.pieces.length>0 && validObservedJoins(evidence.observedJoins,evidence.pieces.length) &&
      evidence.pieces.every(piece=>piece&&typeof piece.name==="string"&&
        (piece.outline===null||p.shapes.some(shape=>shape.kind==="outline"&&shape.id===piece.outline))&&
        Array.isArray(piece.missing)&&piece.missing.every(item=>typeof item==="string")&&
        (piece.cutHold===undefined||typeof piece.cutHold==="string"&&piece.cutHold.trim().length>0&&piece.cutHold.length<=240)&&
        validProjectedReview(piece)&&
        (piece.openTrace===undefined||piece.outline===null&&validPhotoArc(piece.openTrace)&&
          validPhotoPoseEvidence(piece.openTrace)&&validPhotoRulerEvidence(piece.openTrace)&&validPhotoReference(piece.openTrace)))&&
      validPhotoJoins(evidence.photoJoins,evidence.pieces.map(piece=>piece.cutHold?
        p.shapes.find(shape=>shape.id===piece.outline)?.photoCenters?.length||0:0)));
  }
  function validPhotoCenters(shape, shapes) {
    const centers=shape.photoCenters;
    if(centers===undefined)return true;
    if(shape.kind!=="outline"||!shape.closed||!Array.isArray(centers)||centers.length>2048)return false;
    const extent=bounds(shape.points);
    const marks=new Set();
    for(const center of centers){
      const point=center?.point;
      if(!Array.isArray(point)||point.length!==2||!point.every(finite)||
           !owned.insideWithClearance(shape.points,{cx:extent.x+point[0],cy:extent.y+point[1],radius:0}))return false;
      if(center.mark===null)continue;
      if(typeof center.mark!=="string"||marks.has(center.mark))return false;
      const circle=shapes.find(mark=>mark.id===center.mark);
      if(circle?.kind!=="circle"||Math.hypot(circle.cx-extent.x-point[0],circle.cy-extent.y-point[1])>1e-5)
        return false;
      marks.add(center.mark);
    }
    return true;
  }
  function validPhotoOpenings(shape) {
    const openings=shape.photoOpenings;
    if(!validRimIndices(shape.uncertainRimIndices,openings))return false;
    if(openings===undefined)return true;
    const review=shape.origin==="projected-photo-draft" ||
      (shape.origin==="measured-photo-draft" && shape.photoEdgeSuggested===true);
    if(!review||shape.kind!=="outline"||!shape.closed||
        !Array.isArray(openings)||openings.length>64)return false;
    if(!openings.every(path=>Array.isArray(path)&&path.length>=3&&path.length<=511&&
      path.every(point=>Array.isArray(point)&&point.length===2&&point.every(finite)))||
      openings.reduce((count,path)=>count+path.length,0)>2048)return false;
    const extent=bounds(shape.points);
    const paths=openings.map((path,index)=>({id:"review-opening-"+index,kind:"outline",closed:true,
      points:path.map(([x,y])=>[extent.x+x,extent.y+y])}));
    try {
      return owned.interiorPaths({shapes:paths},shape,bounds).length===paths.length;
    } catch {
      return false;
    }
  }
  function validPhotoOpenPaths(shape,paths,fits,allowMeasured=false) {
    if(paths===undefined)return true;
    const measured=allowMeasured&&shape.origin==="measured-photo-draft"&&shape.photoEdgeSuggested===true;
    if((!measured&&shape.origin!=="projected-photo-draft")||shape.kind!=="outline"||!shape.closed||
        !Array.isArray(paths)||paths.length>(measured?256:32))return false;
    if(!paths.every(path=>Array.isArray(path)&&path.length>=2&&path.length<=512&&
      path.every(point=>Array.isArray(point)&&point.length===2&&point.every(finite)))||
      paths.reduce((count,path)=>count+path.length,0)>2048)return false;
    const extent=bounds(shape.points);
    try {
      return paths.every(path=>{
        checkTrace(path,false);
        return fits(shape,path.map(([x,y])=>[extent.x+x,extent.y+y]));
      });
    } catch {
      return false;
    }
  }
  function validStitchPaths(paths,outline,point){
    return paths===undefined||(Array.isArray(paths)&&paths.length<=64&&
      paths.reduce((count,path)=>count+(Array.isArray(path)?path.length:0),0)<=2048&&paths.every(path=>
        Array.isArray(path)&&path.length>=2&&path.length<=512&&path.every(point)&&
        path.slice(1).every((xy,index)=>xy.some((value,axis)=>value!==path[index][axis]))&&
        owned.fitsInteriorSlit({points:outline,closed:true},path)));
  }
  function validVisibleEdges(edges,outline,point){
    return Array.isArray(edges)&&edges.length<=64&&edges.every(edge=>edge&&
      typeof edge.label==="string"&&edge.label.trim().length>0&&edge.label.length<=120&&
      Object.keys(edge).every(key=>["label","points","alignmentAreaPx"].includes(key))&&
      (edge.alignmentAreaPx===undefined||validAlignmentArea(edge.alignmentAreaPx,point))&&Array.isArray(edge.points)&&
      edge.points.length>=2&&edge.points.length<=2048&&edge.points.every(point)&&
      edge.points.every(([x,y],index)=>index===0||x!==edge.points[index-1][0]||y!==edge.points[index-1][1])&&
      (edge.points[0][0]!==edge.points.at(-1)[0]||edge.points[0][1]!==edge.points.at(-1)[1])&&
      edge.points.every(([cx,cy])=>owned.insideWithClearance(outline,{cx,cy,radius:0})));
  }
  function validInferredEdges(edges,outline,point,partial){
    return edges===undefined||partial===true&&Array.isArray(edges)&&edges.length>0&&edges.length<=64&&
      edges.every(edge=>edge&&Object.keys(edge).every(key=>["label","points","basis","sourceSha256"].includes(key))&&
        typeof edge.basis==="string"&&edge.basis.trim().length>0&&edge.basis.length<=240&&
        typeof edge.sourceSha256==="string"&&/^[a-f0-9]{64}$/.test(edge.sourceSha256))&&
      validVisibleEdges(edges.map(({label,points})=>({label,points})),outline,point);
  }
  function validMeasuredStitchPaths(shape){
    const paths=shape.photoStitchPaths;
    if(paths===undefined)return true;
    if(shape.origin!=="measured-photo-draft"||shape.kind!=="outline"||!shape.closed||!Array.isArray(paths))return false;
    const extent=bounds(shape.points);
    const point=xy=>Array.isArray(xy)&&xy.length===2&&xy.every(finite);
    if(!paths.every(path=>Array.isArray(path)&&path.every(point)))return false;
    return validStitchPaths(paths.map(path=>path.map(([x,y])=>[extent.x+x,extent.y+y])),shape.points,point);
  }
  function validMeasuredEdgeSlit(path, project) {
    if(path.edgeConnected===undefined)return true;
    if(path.edgeConnected!==true||path.kind!=="outline"||path.closed)return false;
    const pieces=project.ownedPieces?.filter(piece=>piece.paths?.includes(path.id))||[];
    if(pieces.length!==1)return false;
    const outline=project.shapes.find(shape=>shape.id===pieces[0].outline);
    if(outline?.origin!=="measured-photo-draft"||!outline.closed)return false;
    try {
      checkTrace(path.points,false);
      return owned.fitsEdgeSlit(outline,path.points);
    } catch {
      return false;
    }
  }
  function validAlignmentArea(area,point){
    return Array.isArray(area)&&area.length===4&&area.every(point)&&
      area.every((a,i)=>alignmentSide(a,area[(i+1)%4],area[(i+2)%4])>0);
  }
  function validPixelComparison(comparison, outline, observed) {
    const pair=values=>Array.isArray(values)&&values.length===2&&values.every(value=>finite(value)&&value>=0);
    if(!comparison||!Object.keys(comparison).every(key=>["heldLandmarksPx","leatherLandmarksPx","edgeBoundsPx","edgeHotspotsPx","alignmentAreaPx","oppositeFace"].includes(key))||
      (comparison.oppositeFace!==undefined&&comparison.oppositeFace!==true)||
      !pair(comparison.heldLandmarksPx)||!pair(comparison.edgeBoundsPx)||
      (comparison.leatherLandmarksPx!==undefined&&!pair(comparison.leatherLandmarksPx))||
      comparison.edgeBoundsPx[0]>comparison.edgeBoundsPx[1])return false;
    const area=comparison.alignmentAreaPx;
    const alignmentPoint=p=>Array.isArray(p)&&p.length===2&&p.every(n=>finite(n)&&n>=0&&n<=65536);
    if(area!==undefined&&!validAlignmentArea(area,alignmentPoint))return false;
    const marks=comparison.edgeHotspotsPx;
    if(marks===undefined)return true;
    if(!Array.isArray(marks)||marks.length!==2||!marks.every(p=>Array.isArray(p)&&p.length===2&&
      p.every(n=>finite(n)&&Math.abs(n)<=65536)))return false;
    const [a,b]=marks;
    return Math.abs(Math.hypot(a[0]-b[0],a[1]-b[1])-comparison.edgeBoundsPx[0])<.001&&
      closestOnArc(a,[...observed,observed[0]]).distance<.001&&
      closestOnArc(b,[...outline,outline[0]]).distance<.001;
  }
  function validRimIndices(uncertain,rims) {
    return uncertain===undefined || (Array.isArray(uncertain)&&new Set(uncertain).size===uncertain.length&&
      uncertain.every(index=>Number.isInteger(index)&&index>=0&&index<(rims?.length||0)));
  }
  function validPixelRims(rims, outline, point, uncertain) {
    if(!validRimIndices(uncertain,rims))return false;
    if(rims===undefined)return true;
    if(!Array.isArray(rims)||rims.length>64||
        !rims.every(rim=>Array.isArray(rim)&&rim.length>=3&&rim.length<=511&&rim.every(point))||
        rims.reduce((count,rim)=>count+rim.length,0)>2048)return false;
    const paths=rims.map((points,index)=>({id:"review-rim-"+index,kind:"outline",points,closed:true}));
    const source={shapes:paths};
    try {
      for(const rim of paths)checkTrace(rim.points);
      return owned.interiorPaths(source,{id:"review-part",points:outline,closed:true},bounds).length===paths.length&&
        paths.every(rim=>owned.interiorPaths(source,rim,bounds).length===0);
    } catch {
      return false;
    }
  }
  function valid(p) {
    if(!validFinishedPhoto(p?.finishedPhoto))return false;
    if(p?.unit==="px"){
      const review=p.photoReview;
      const size=review?.imageSize;
      if(size!==undefined&&(!Array.isArray(size)||size.length!==2||
        !size.every(value=>Number.isInteger(value)&&value>0&&value<=65536)))return false;
      const point=row=>Array.isArray(row)&&row.length===2&&row.every((value,index)=>finite(value)&&
        (size?value>=0&&value<=size[index]:Math.abs(value)<=65536));
      const path=rows=>Array.isArray(rows)&&rows.length>=3&&rows.length<=2048&&rows.every(point);
      if(!path(review?.outline))return false;
      const features=review.features;
      if(features===undefined){
        if(!path(review.rimPoints))return false;
      }else{
        if(!features||review.rimPoints!==undefined||review.comparison!==undefined||
          Object.keys(features).some(key=>!["slitAxes","openingCenters","openingRims","uncertainRimIndices","reliefSlitCenters",
            "visibleEdges","inferredEdges","outlineLabel","otherParts","photoJoins","observedJoins","partCapture","stitchPaths",
            "insertSeams","edgeCheckSpans","preCutMarks","projectedOpenings"].includes(key))||
          !Array.isArray(features.slitAxes)||features.slitAxes.length>256||
          !Array.isArray(features.openingCenters)||features.openingCenters.length>2048)return false;
        const validLabel=label=>typeof label==="string"&&label.trim().length>0&&label.length<=120;
        const validEdgeCheckSpans=spans=>spans===undefined||Array.isArray(spans)&&spans.length<=32&&
          spans.every(span=>span&&Object.keys(span).every(key=>["points","label"].includes(key))&&
            validLabel(span.label)&&Array.isArray(span.points)&&span.points.length===2&&
            span.points.every(point)&&span.points[0].toString()!==span.points[1].toString());
        const validCenters=(centers,outline)=>Array.isArray(centers)&&centers.length<=2048&&centers.every(point)&&
          new Set(centers.map(center=>center.toString())).size===centers.length&&
          centers.every(([cx,cy])=>owned.insideWithClearance(outline,{cx,cy,radius:0}));
        const otherParts=features.otherParts===undefined?[]:features.otherParts;
        if(!Array.isArray(otherParts)||otherParts.length>31||
          (otherParts.length||features.outlineLabel!==undefined)&&!validLabel(features.outlineLabel))return false;
        if(!otherParts.every(part=>part&&Object.keys(part).every(key=>
          ["label","outline","openingCenters","openingRims","uncertainRimIndices","reliefSlitCenters","stitchPaths",
            "insertSeams","edgeCheckSpans","partialOutline","visibleEdges","inferredEdges","preCutMarks"].includes(key))&&
          validLabel(part.label)&&path(part.outline)&&validCenters(part.openingCenters,part.outline)&&
          validRimIndices(part.reliefSlitCenters,part.openingCenters)&&
          (part.preCutMarks===undefined||validCenters(part.preCutMarks,part.outline))&&
          validPixelRims(part.openingRims,part.outline,point,part.uncertainRimIndices)&&
          validPixelRims(part.insertSeams,part.outline,point)&&
          validEdgeCheckSpans(part.edgeCheckSpans)&&
          validStitchPaths(part.stitchPaths,part.outline,point)&&
          validInferredEdges(part.inferredEdges,part.outline,point,part.partialOutline)&&
          (part.partialOutline===undefined&&part.visibleEdges===undefined||
            review.partialOutline===true&&part.partialOutline===true&&
              validVisibleEdges(part.visibleEdges,part.outline,point)&&part.visibleEdges.length>0)))return false;
        if(new Set([features.outlineLabel,...otherParts.map(part=>part.label)]).size!==otherParts.length+1)return false;
        const partCount=otherParts.length+1;
        if(!validObservedJoins(features.observedJoins,partCount))return false;
        if(features.partCapture!==undefined&&(!validLabel(features.outlineLabel)||!Array.isArray(features.partCapture)||
          features.partCapture.length!==partCount||!features.partCapture.every(request=>
            typeof request==="string"&&request.trim().length>0&&request.length<=240)))return false;
        if(features.photoJoins!==undefined&&(!validLabel(features.outlineLabel)||
          !validPhotoJoins(features.photoJoins,[features.openingCenters.length,...otherParts.map(part=>part.openingCenters.length)])))return false;
        try{for(const part of otherParts)checkTrace(part.outline);}
        catch{return false;}
        const edges=features.visibleEdges===undefined?[]:features.visibleEdges;
        if(!validVisibleEdges(edges,review.outline,point)||!validInferredEdges(features.inferredEdges,review.outline,point,review.partialOutline)||
          !features.outlineLabel&&!features.slitAxes.length&&!features.openingCenters.length&&
          !features.openingRims?.length&&!features.stitchPaths?.length&&!features.insertSeams?.length&&
          !edges.length&&!otherParts.length)return false;
        if(review.partialOutline===true&&!edges.length)return false;
        if(!features.slitAxes.every(axis=>Array.isArray(axis)&&axis.length===2&&axis.every(point)&&
          (axis[0][0]!==axis[1][0]||axis[0][1]!==axis[1][1])&&
          owned.fitsInteriorSlit({points:review.outline,closed:true},axis)))return false;
        if(!validCenters(features.openingCenters,review.outline)||
          !validRimIndices(features.reliefSlitCenters,features.openingCenters)||
          (features.preCutMarks!==undefined&&(!validLabel(features.outlineLabel)||!validCenters(features.preCutMarks,review.outline)))||
          !validPixelRims(features.openingRims,review.outline,point,features.uncertainRimIndices)||
          !validPixelRims(features.projectedOpenings,review.outline,point)||
          !validPixelRims(features.insertSeams,review.outline,point)||
          !validEdgeCheckSpans(features.edgeCheckSpans)||
          !validStitchPaths(features.stitchPaths,review.outline,point))
          return false;
      }
      try{
        checkTrace(review.outline);
        if(review.comparison!==undefined)checkTrace(review.rimPoints);
      }
      catch{return false;}
      return p.version===1&&typeof p.name==="string"&&p.name.trim().length>0&&p.name.length<=120&&
        Object.keys(p).every(key=>["version","unit","name","shapes","photoReview","edited","finishedPhoto"].includes(key))&&
        Array.isArray(p.shapes)&&p.shapes.length===0&&review&&typeof review==="object"&&
        Object.keys(review).every(key=>["photoHashes","imageSize","outline","rimPoints","missing","comparison","features","composite","partialOutline","scalePlane"].includes(key))&&
        (review.scalePlane===undefined||Boolean(photoPlaneNotice(review.scalePlane)&&
          (features&&size&&review.photoHashes?.length===1||review.comparison&&review.photoHashes?.length===2)))&&
        (review.composite===undefined||review.composite===true&&Boolean(features&&size&&review.photoHashes?.length===1))&&
        (review.partialOutline===undefined||review.partialOutline===true&&Boolean(features&&size&&review.photoHashes?.length===1))&&
        Array.isArray(review.photoHashes)&&(review.photoHashes.length===2||features!==undefined&&review.photoHashes.length===1)&&
        new Set(review.photoHashes).size===review.photoHashes.length&&
        review.photoHashes.every(hash=>typeof hash==="string"&&/^[a-f0-9]{64}$/.test(hash))&&
        Array.isArray(review.missing)&&review.missing.length>0&&review.missing.length<=12&&
        review.missing.every(note=>typeof note==="string"&&note.trim().length>0&&note.length<=240)&&
        (review.comparison===undefined||validPixelComparison(review.comparison,review.outline,review.rimPoints));
    }
    return p?.version===1 && p.unit==="mm" && typeof p.name==="string" && Array.isArray(p.shapes) &&
      p.photoReview===undefined &&
      new Set(p.shapes.map(s=>s?.id)).size===p.shapes.length &&
      p.shapes.every(s=>s&&typeof s.id==="string"&&(s.kind==="circle"?
        [s.cx,s.cy,s.radius].every(finite)&&s.radius>0:
        s.kind==="outline"&&Array.isArray(s.points)&&s.points.length>=2&&
        s.points.every(v=>Array.isArray(v)&&v.length===2&&v.every(finite)))) && seam.validPairs(p) && validAssembly(p) &&
      p.shapes.every(shape=>validPhotoCenters(shape,p.shapes) && validPhotoOpenings(shape) &&
        (shape.photoReliefSlitCenters===undefined||shape.origin==="measured-photo-draft" &&
          Array.isArray(shape.photoCenters) && validRimIndices(shape.photoReliefSlitCenters,shape.photoCenters)) &&
        validPhotoOpenPaths(shape,shape.photoSlits,owned.fitsInteriorSlit,true) &&
        validPhotoOpenPaths(shape,shape.photoEdgeSlits,owned.fitsEdgeSlit) &&
        validMeasuredStitchPaths(shape) &&
        validPhotoPoseEvidence(shape) && validPhotoRulerEvidence(shape) && validPhotoReference(shape) &&
        validPhotoTagScale(shape) &&
        (shape.photoJoin?.cardChecks===undefined||Array.isArray(shape.photoJoin.cardChecks) &&
          shape.photoJoin.cardChecks.length===2 &&
          shape.photoJoin.cardChecks.every(card=>card===null||validPhotoReference({photoReference:card}))) &&
        (shape.photoEdgeSuggested===undefined || shape.photoEdgeSuggested===true &&
          shape.kind==="outline" && shape.closed && shape.origin==="measured-photo-draft") &&
        (shape.photoEdgeColorSpreadMm===undefined || shape.photoEdgeSuggested===true &&
          finite(shape.photoEdgeColorSpreadMm) && shape.photoEdgeColorSpreadMm>=0) &&
        (shape.origin!=="projected-photo-draft" || p.assemblyEvidence?.pieces.some(
          piece=>piece.outline===shape.id && piece.cutHold))) &&
      (p.ownedPieces===undefined || (Array.isArray(p.ownedPieces) && p.ownedPieces.every(piece=>
        piece&&typeof piece.outline==="string"&&Array.isArray(piece.marks)&&piece.marks.every(id=>typeof id==="string")&&
        (piece.paths===undefined||(Array.isArray(piece.paths)&&new Set(piece.paths).size===piece.paths.length&&
          piece.paths.every(id=>typeof id==="string"&&id!==piece.outline)))))) &&
      p.shapes.every(shape=>validMeasuredEdgeSlit(shape,p)) &&
      validPhotoInteriorOwnership(p);
  }
  function validPhotoInteriorOwnership(project){
    try{
      const recorded=new Set();
      for(const outline of project.shapes){
        owned.verifyPhotoInteriorPaths(project,outline);
        for(const id of outline.photoInteriorPathIds||[]){
          if(recorded.has(id))return false;
          recorded.add(id);
        }
      }
      return project.shapes.every(shape=>{
        if(shape.origin!=="measured-photo-interior")return true;
        if(!recorded.has(shape.id)||owned.pieceIndex(project,shape.id))return false;
        checkTrace(shape.points,shape.closed);
        return true;
      });
    }catch{return false;}
  }
  by("project").onchange=async e=>{
    const file=e.target.files[0];
    if(!file)return;
    e.target.value="";
    const request=++latestProjectImport;
    try {
      const p=await readProjectFile(file);
      if(request!==latestProjectImport)return;
      if(!valid(p))throw Error(p?.photoReview?"Choose a valid unscaled photo review.":"Choose a valid millimetre workbench project.");
      switchProject(p,{reference:reference?.sourceSha256===p.sourceSha256?reference:null});
      const reviewOnly=!project.shapes.length&&project.assemblyEvidence?.pieces.some(piece=>piece.projectedReview);
      message(reviewOnly||p.unit==="px"?"Photo review loaded. Cut export is on hold.":"Loaded. Select a line on the canvas.");
    } catch(e){if(request===latestProjectImport)message(e.message);}
  };
  async function readProjectFile(file){
    if(file.size>32*1024*1024)throw Error("Choose a workbench JSON project smaller than 32 MiB.");
    try{return JSON.parse(await file.text());}
    catch{throw Error("Could not read this workbench JSON. Open an intact project saved from the workbench.");}
  }
  async function readLocalDXF(file){
    const response=await fetch("/import-dxf",{method:"POST",body:file,headers:{"Content-Type":"application/octet-stream"}});
    const body=await response.json();
    if(!response.ok)throw Error(body.error);
    if(!valid(body))throw Error("Import did not return a valid project.");
    return {...body,name:file.name};
  }
  const localDxf=location.hostname==="127.0.0.1";
  by("dxfControl").hidden=by("referenceDxfControl").hidden=!localDxf;
  by("assemblyControl").hidden=!localDxf;
  by("assemblyImport").onchange=async e=>{
    const file=e.target.files[0];
    if(!file)return;
    e.target.value="";
    const active=project, request=++latestProjectImport;
    try{
      message("Reconstructing calibrated observations.");
      const response=await fetch("/reconstruct-assembly",{method:"POST",body:file,
        headers:{"Content-Type":"application/json"}});
      const result=await response.json();
      if(request!==latestProjectImport||active!==project)return;
      if(!response.ok)throw Error(result.error);
      if(!valid(result))throw Error("The observations did not return a valid draft.");
      const outline=result.assemblyEvidence.pieces.find(item=>item.outline)?.outline??null;
      switchProject(result,{selected:outline,
        focusReview:result.shapes.find(shape=>shape.id===outline)?.origin==="projected-photo-draft"});
      if(project.assemblyEvidence.pieces.some(piece=>piece.projectedReview)){
        message("Photo observations loaded. Dashed lines show visible evidence. See the cut hold for missing measurements.");
      }else{
        message(selected?"Assembly observations loaded. Draft geometry is ready to review.":
          "Assembly observations loaded. See which views or measurements are still needed.");
      }
    }catch(error){
      if(request===latestProjectImport&&active===project)message(error.message);
    }
  };
  by("dxf").onchange=async e=>{
    const file=e.target.files[0];
    if(!file)return;
    e.target.value="";
    const request=++latestProjectImport;
    try{
      message("Reading the original DXF locally.");
      const next=await readLocalDXF(file);
      if(request!==latestProjectImport)return;
      switchProject(next,{reference:clone(next)});
      message("Original DXF loaded and kept for comparison during this session.");
    }catch(error){if(request===latestProjectImport)message(error.message);}
  };
  by("referenceDxf").onchange=async e=>{
    const file=e.target.files[0];if(!file)return;
    const active=project;
    try{
      const source=await readLocalDXF(file);
      if(project!==active)throw Error("Reopen the reference for the currently loaded project.");
      if(!source.sourceSha256||source.sourceSha256!==project.sourceSha256)
        throw Error("This original DXF does not match the active project's source.");
      reference=source;message("Original DXF reference verified for the saved project.");
    }catch(error){message(error.message);}
  };
  by("patternReference").onchange=async e=>{
    const file=e.target.files[0],active=project;
    if(!file)return;
    try{
      const original=await readProjectFile(file);
      if(project!==active)return;
      if(!valid(original)||!original.sourceSha256)throw Error("Choose a prepared original pattern project.");
      reference=original;message("Original pattern reference loaded.");
    }catch(error){message(error.message);}
  };
  by("chooseMarks").onclick=()=>{
    if(!project.shapes.some(s=>s.id===selected&&s.kind==="outline"&&s.closed&&s.origin!=="measured-photo-interior")){
      message("Select a closed outline first.");return;
    }
    preview=null;pendingMarks=new Set(owned.pieceIndex(project,selected)?.marks||[]);
    message("Select the circles that belong to this piece, then confirm. An empty selection confirms an outline-only piece.");
    draw();
  };
  by("confirmMarks").onclick=()=>{
    if(!pendingMarks)return;
    try{
      if(project.sourceKind==="finished-product-hypothesis")
        throw Error("Use measured flat geometry before confirming a finished-photo hypothesis for print.");
      const piece=owned.makePiece(project,selected,[...pendingMarks],checkTrace);
      const outline=project.shapes.find(shape=>shape.id===selected);
      if(project.sourceSha256&&outline.origin!=="measured-photo-draft"&&reference?.sourceSha256===project.sourceSha256){
        const base=owned.sourceOutline(reference,outline,piecePrintTools.rejoin);
        const paths=owned.interiorPaths(reference,base,bounds).map(path=>path.id);
        const assigned=new Set((project.ownedPieces||[]).filter(row=>row.outline!==selected)
          .flatMap(row=>[row.outline,...(row.paths||[])]));
        if(paths.some(id=>assigned.has(id))||assigned.has(selected))
          throw Error("An interior path already belongs to another confirmed piece.");
        piece.paths=paths;
      }
      else if(owned.pieceIndex(project,selected)?.paths)
        piece.paths=[...owned.pieceIndex(project,selected).paths];
      history.push({project:clone(project),selected,edited});
      project.ownedPieces=[...(project.ownedPieces||[]).filter(p=>p.outline!==selected),piece];
      edited=true;pendingMarks=null;draw();message(piece.marks.length+" marks confirmed for this piece.");
    }catch(error){message(error.message);}
  };
  by("suggestMarks").onclick=()=>{
    if(!pendingMarks)return;
    pendingMarks=new Set(owned.nearbyMarks(project,selected));
    draw();message("Review all suggested interior circles, then confirm the marks.");
  };
  function requireReviewCutGeometry(){
    if(project.unit==="px")throw Error("Cut template on hold. Verify physical scale before cutting.");
    if(project.shapes.length)return;
    const piece=project.assemblyEvidence?.pieces.find(piece=>piece.projectedReview);
    if(piece)throw Error("Cut template on hold for "+piece.name+". "+piece.cutHold);
  }
  function printPaper(createTemplate,filename,description){
    try{
      if(pendingMarks||preview||photo)throw Error("Finish the current change before printing.");
      if(project.sourceKind==="finished-product-hypothesis")
        throw Error("Use measured flat geometry before printing a finished-photo hypothesis.");
      requireReviewCutGeometry();
      const print=createTemplate(by("paperSize").value);
      const draft=print.photoDraft||print.designDraft;
      const html=print.designDraft&&!print.photoDraft?
        print.html.replaceAll("<header>","<header>PATTERN DRAFT | "):print.html;
      download(draft?"draft-"+filename:filename,html,"text/html");
      message(description(print)+(print.photoDraft?" Photo draft for inspection only. Do not cut.":""));
    }catch(error){message(error.message);}
  }
  by("paperExport").onclick=()=>printPaper(
    paper=>paperTemplate(project,reference,selected,paper,declaredWidth()),"leather-paper-template.html",
    print=>"Paper template exported: "+print.pages+" pages, "+print.marks+" marks."+
      (print.interiorPaths?" Kept "+print.interiorPaths+" interior source paths.":""));
  by("paperExportConfirmed").onclick=()=>printPaper(
    paper=>owned.printConfirmedPieces(project,reference,paper,piecePrintTools),"leather-confirmed-pieces.html",
    print=>"Paper packet exported: "+print.pieces+" pieces, "+print.pages+" pages, "+print.marks+" marks."+
      (print.interiorPaths?" Kept "+print.interiorPaths+" interior source paths.":""));
  by("photo").onchange=e=>{
    const file=e.target.files[0];if(!file)return;
    e.target.value="";
    if(project.unit==="px"){message("Start a new pattern to trace a calibrated photo.");return;}
    const request=++photoRequest;
    const url=URL.createObjectURL(file),img=new Image();
    img.onload=async()=>{
      let hash;
      try{hash=await photoHash(file);}
      catch{
        URL.revokeObjectURL(url);
        if(request===photoRequest)message("This photo could not be verified.");
        return;
      }
      if(request!==photoRequest){URL.revokeObjectURL(url);return;}
      if(photo)URL.revokeObjectURL(photo.url);
      preview=null;pendingMarks=null;photo={url,hash,file,name:file.name,image:img,w:img.naturalWidth,h:img.naturalHeight,
        marks:[],points:[],holes:[],holeRims:[],landmarks:[],leatherChecks:[],scaleCount:2,reviewParts:[],
        interiorCuts:[],interiorTrace:null,stitchPaths:[],stitchTrace:null,insertSeams:[],insertTrace:null};
      by("photoReviewPieceName").value="";
      by("photoPart").value="";
      by("photoHoleSizeMeasured").checked=false;
      by("horizontalPrintLength").value=by("verticalPrintLength").value=by("diagonalPrintLength").value="";
      mode="";updatePhotoParts();draw();
    };
    img.onerror=()=>{URL.revokeObjectURL(url);if(request===photoRequest)message("This image could not be opened.");};
    img.src=url;
  };
  function showFinishedPhoto(){
    finishedPhotoRequest++;
    const image=by("referenceImage");
    const panel=by("referencePanel");
    const active=project;
    panel.hidden=true;
    image.onload=null;
    image.onerror=null;
    image.removeAttribute("src");
    if(!active.finishedPhoto)return;
    image.onload=()=>{if(active===project)panel.hidden=false;};
    image.onerror=()=>{
      if(active!==project)return;
      delete active.finishedPhoto;
      message("This reference image could not be opened.");
    };
    image.src=active.finishedPhoto;
  }
  by("reference").onchange=async e=>{
    const file=e.target.files[0];
    e.target.value="";
    if(!file)return;
    const active=project;
    const request=++finishedPhotoRequest;
    const source=new Image();
    const url=URL.createObjectURL(file);
    try{
      source.src=url;
      await source.decode();
      if(active!==project||request!==finishedPhotoRequest)return;
      const scale=Math.min(1,1600/Math.max(source.naturalWidth,source.naturalHeight));
      const canvas=document.createElement("canvas");
      canvas.width=Math.max(1,Math.round(source.naturalWidth*scale));
      canvas.height=Math.max(1,Math.round(source.naturalHeight*scale));
      const context=canvas.getContext("2d",{alpha:false});
      context.fillStyle="white";
      context.fillRect(0,0,canvas.width,canvas.height);
      context.drawImage(source,0,0,canvas.width,canvas.height);
      const encoded=canvas.toDataURL("image/jpeg",.82);
      if(!validFinishedPhoto(encoded))throw Error("Unsupported reference image.");
      active.finishedPhoto=encoded;
      showFinishedPhoto();
    }catch{
      if(active===project&&request===finishedPhotoRequest)
        message("This reference image could not be opened.");
    }finally{
      URL.revokeObjectURL(url);
    }
  };
  by("removeFinishedPhoto").onclick=()=>{
    delete project.finishedPhoto;
    showFinishedPhoto();
  };
  function clearPhoto(){photoRequest++;if(photo) URL.revokeObjectURL(photo.url);photo=null;mode="";}
  by("cancelPhoto").onclick=()=>{clearPhoto();draw();};
  by("zoomPhoto").onclick=()=>{photo.zoom=!photo.zoom;draw();};
  by("photoOffPlane").onchange=()=>{
    if(!photo)return;
    gridRequest++;
    if(by("photoOffPlane").checked){
      photo.scalePlane="off-plane";mode="";
      message("Add the trace to a photo review to keep it in pixels.");
    }else{
      delete photo.scalePlane;
      message("Scale controls are available. Use scale marks at the leather face height.");
    }
    draw();
  };
  by("photoStacked").onchange=()=>{
    if(!photoPlaneNotice(photo?.scalePlane))return;
    photo.scalePlane=by("photoStacked").checked?"stacked":"off-plane";
    draw();
  };
  function beginScale(count,card){
    if(!photo||photoPlaneNotice(photo.scalePlane))return;
    gridRequest++;photo.grid=null;
    mode="cal";photo.scaleCount=count;photo.marks=[];photo.checks=card?[]:null;photo.holeRims=[];
    photo.rulerPoints=[];photo.rulerDirections=[];photo.rulerSpans=[];draw();
    message(card?"Click crosshair centers 1, 2, 3, then 4.":
      count===4?"Click the reference corners clockwise from top left.":"Click both ends of the known distance.");
  }
  by("photoGrid").onchange=async e=>{
    const file=e.target.files[0], active=photo;
    e.target.value="";
    if(!file||!active)return;
    const planeNotice=photoPlaneNotice(active.scalePlane);
    if(planeNotice){message(planeNotice);return;}
    const request=++gridRequest;
    try {
      if(file.size>1024*1024)throw Error("Choose a grid file up to 1 MiB.");
      const packet=JSON.parse(await file.text());
      if(photo!==active||request!==gridRequest)return;
      if(packet?.imageSha256!==active.hash)throw Error("This grid file belongs to a different photo.");
      const grid=readPhotoGrid(packet,active.w,active.h);
      active.grid=grid;active.checks=null;active.marks=[];active.holeRims=[];
      active.rulerPoints=[];active.rulerDirections=[];active.rulerSpans=[];mode="";
      draw();message("Grid loaded. Held-back grid error at the 95th percentile: "+packet.heldOutP95Mm.toFixed(2)+" mm.");
    }catch(error){if(photo===active&&request===gridRequest)message(error.message);}
  };
  by("cal").onclick=()=>beginScale(2,false);
  by("checkPhotoRuler").onclick=()=>{
    if(photoPlaneNotice(photo?.scalePlane))return;
    if(!photo?.grid&&photo?.checks?.length!==4)return;
    if(!photo.grid&&["horizontalPrintLength","verticalPrintLength"].some(id=>!(Number(by(id).value)>0))){
      message("Measure both printed check lines before checking a separate ruler span.");
      return;
    }
    const expected=Number(by("photoRulerLength").value);
    if(!finite(expected)||expected<=0||expected>2000){
      message("Enter a ruler distance greater than 0 and up to 2,000 mm.");
      return;
    }
    photo.rulerExpectedMm=expected;
    photo.rulerPoints=[];mode="ruler-check";draw();
    message("Click the two ends of a known span on a separate ruler level with the leather face.");
  };
  by("cal4").onclick=()=>beginScale(4,false);
  by("photoCard").onclick=()=>{
    if(photoPlaneNotice(photo?.scalePlane))return;
    by("distance").value=photoScale.PHOTO_CARD_WIDTH_MM;
    by("referenceHeight").value=photoScale.PHOTO_CARD_HEIGHT_MM;
    beginScale(4,true);
  };
  function photoMetrics(active,alignmentPoints=[]){
    const planeNotice=photoPlaneNotice(active.scalePlane);
    if(planeNotice)throw Error(planeNotice);
    if(!active.checks)return {card:null,width:+by("distance").value,height:+by("referenceHeight").value};
    const points=[...alignmentPoints,...active.points,
      ...active.holes.flatMap(({point,diameter})=>[point,...(diameter??[])]),
      ...active.interiorCuts.flatMap(cut=>cut.points),
      ...[...(active.keptOpenings??[])].flatMap(index=>active.openingSuggestions[index])];
    return printedReferenceMetrics(active,points);
  }
  function printedReferenceMetrics(active,points){
    const raw=[by("horizontalPrintLength").value,by("verticalPrintLength").value];
    const spans=raw.every(value=>value==="")?undefined:raw.map(Number);
    const diagonal=by("diagonalPrintLength").value;
    const card=photoScale.checkPhotoCard(active.marks,active.checks,points,spans,
      diagonal===""?undefined:Number(diagonal));
    const [width,height]=photoScale.photoCardSize(spans);
    return {card,width,height};
  }
  by("photoPart").onchange=draw;
  by("markPhotoMatches").onclick=()=>{
    photo.landmarks=[];mode="shared";draw();
    message(photo.measuredOppositeFace&&firstPhotoPose?
      "On the reverse, mark the same three spread-out landmarks in the first photo's physical order, then the same fourth check point.":
      "Mark three shared points spread across the piece, then a fourth point for checking. Use the same order in both photos.");
  };
  by("measuredOppositeFace").onchange=()=>{
    photo.measuredOppositeFace=by("measuredOppositeFace").checked;
    photo.landmarks=[];photo.centerCheck=null;mode="";draw();
    message(photo.measuredOppositeFace?
      "Use the same marked piece. Mark all four points again and verify the scale along both axes in each photo.":
      "Mark the four points again for a same-face comparison.");
  };
  by("markPixelMatches").onclick=()=>{
    photo.landmarks=[];mode="shared-pixels";draw();
    message(photo.oppositeFace&&firstPixelView?
      "Mark the same four points on the leather in the first photo's physical order. They should run counterclockwise here. Then mark the same two inside check points.":
      "Mark four shared points clockwise around the whole cut edge, then two check points inside them. Use the same order in both photos.");
  };
  by("oppositeFace").onchange=()=>{
    photo.oppositeFace=by("oppositeFace").checked;
    photo.landmarks=[];photo.leatherChecks=[];mode="";draw();
    message(photo.oppositeFace?
      "Use marks that identify this individual piece on both faces. Mark the six points again in the first photo's physical order.":
      "Mark the six shared points again for a same-face comparison.");
  };
  by("markLeatherChecks").onclick=()=>{
    photo.leatherChecks=[];mode="leather-checks";draw();
    message("Mark two identifiable points on the leather in the same order in both photos. The points need to be inside the traced edge and the alignment area.");
  };
  by("clearPixelView").onclick=()=>{
    firstPixelView=null;
    if(photo?.oppositeFace){
      photo.oppositeFace=false;photo.landmarks=[];photo.leatherChecks=[];mode="";
    }
    draw();message("First pixel view cleared.");
  };
  by("comparePhotoPixels").onclick=async()=>{
    const active=photo, baseline=firstPixelView, request=photoRequest;
    try{
      if(baseline){
        await checkPhotoPair(baseline,active);
        if(photo!==active||firstPixelView!==baseline||request!==photoRequest)return;
      }
      if(active.reviewParts.length)throw Error("Open the current photo review or remove its added pieces first.");
      if(active.interiorTrace||active.interiorCuts.length)
        throw Error("Apply the measured cuts or remove them before starting an unscaled comparison.");
      if(active.stitchTrace||active.stitchPaths.length)
        throw Error("Save the stitching in a photo review before comparing unscaled outlines.");
      if(active.insertTrace||active.insertSeams.length)
        throw Error("Add the piece to a photo review to keep its insert seams before comparing outlines.");
      if(active.landmarks.length!==6)throw Error("Mark six shared points for pixel review first.");
      if(active.points.length<3||active.points.length>1600)throw Error("Trace the complete visible cut edge first.");
      checkTrace(active.points);
      const view={hash:active.hash,file:active.file,name:active.name,image:active.image,
        landmarks:clone(active.landmarks),edge:clone(active.points),leatherChecks:clone(active.leatherChecks),
        scalePlane:active.scalePlane,oppositeFace:Boolean(baseline&&active.oppositeFace)};
      if(view.leatherChecks.length===1)throw Error("Mark both leather points before saving the comparison.");
      if(!firstPixelView){
        firstPixelView=view;
        draw();message("First pixel view saved. Open a new capture from another position and mark the same six points and cut edge.");
        return;
      }
      const review={...compareUnscaledPhotoPair(firstPixelView,view),photoHashes:[firstPixelView.hash,view.hash],
        missing:["Use a verified scale in the leather plane and check the cut edge and bare hole rims before cutting."]};
      if(view.oppositeFace)
        review.missing.unshift("Confirm both faces are of the same marked piece. Similar outlines alone cannot establish a pairing.");
      const planes=[firstPixelView.scalePlane,view.scalePlane];
      if(planes.includes("stacked"))review.scalePlane="stacked";
      else if(planes.includes("off-plane"))review.scalePlane="off-plane";
      const next={version:1,unit:"px",name:"Two-photo edge review",shapes:[],photoReview:review};
      if(!valid(next))throw Error("The photo comparison goes outside the usable image range.");
      history.push({project:clone(project),selected,edited});
      project=next;selected=null;preview=null;pendingMarks=null;edited=false;focusReview=false;
      firstPixelView=null;clearPhoto();showFinishedPhoto();draw();
      message("Photo review loaded. Cut export is on hold. Use Undo to return to the previous project."+
        (localDxf?"":" Use the local launcher to check for crops of the same capture."));
    }catch(error){if(photo===active&&firstPixelView===baseline&&request===photoRequest)message(error.message);}
  };
  by("clearPhotoPose").onclick=()=>{
    firstPhotoPose=null;
    if(photo){
      photo.centerCheck=null;
      if(photo.measuredOppositeFace){
        photo.measuredOppositeFace=false;photo.landmarks=[];mode="";
      }
    }
    draw();message("First comparison view cleared.");
  };
  const photoPoseScaleFields=["distance","referenceHeight","horizontalPrintLength","verticalPrintLength","diagonalPrintLength"];
  for(const id of photoPoseScaleFields)by(id).addEventListener("input",()=>{
    if(!photo)return;
    if(photo.checks&&id.endsWith("PrintLength")){
      photo.rulerDirections=[];
      photo.rulerSpans=[];
      if(mode==="ruler-check"){
        mode="";photo.rulerPoints=[];
        message("The printed reference measurement changed. Start the ruler check again.");
      }
    }
    if(photo.centerCheck)photo.centerCheck=null;
    draw();
  });
  function photoPoseSignature(active){
    const scale=photoPoseScaleFields.map(id=>by(id).value);
    return JSON.stringify([active.landmarks,active.marks,active.checks,active.points,active.holes,scale,
      active.measuredOppositeFace===true]);
  }
  by("comparePhotoPose").onclick=async()=>{
    const active=photo, baseline=firstPhotoPose, request=photoRequest;
    if(active.centerCheck){active.centerCheck=null;draw();}
    try{
      if(baseline){
        await checkPhotoPair(baseline,active);
        if(photo!==active||firstPhotoPose!==baseline||request!==photoRequest)return;
      }
      if(active.landmarks.length!==4)throw Error("Mark four shared points first.");
      if(!active.grid&&active.marks.length!==active.scaleCount)throw Error("Calibrate this photo before comparing views.");
      if(active.interiorTrace)throw Error("Keep or remove the current cut trace before comparing views.");
      if(active.holeRims.length)throw Error("Finish marking the current hole rim or clear it before comparing views.");
      const rulerHold=photoRulerFailures.get(active.hash)??photoRulerFailures.get(baseline?.hash);
      if(rulerHold)
        throw Error("The independent ruler disagrees with the "+rulerReference(rulerHold)+
          " in one of these photos. Use a new photo with an independently measured scale before comparing views.");
      const {card,width,height}=photoMetrics(active,active.landmarks);
      if(card&&!card.printedSpansMm)
        throw Error("Measure both printed check lines before comparing views in millimetres.");
      const oppositeFace=Boolean(baseline&&active.measuredOppositeFace);
      const scaleChecked=Boolean(card?.printedSpansMm||active.grid&&active.rulerDirections?.length===2);
      if(oppositeFace&&(!baseline.scaleChecked||!scaleChecked))
        throw Error("For a front-to-back comparison, verify scale on both axes in both photos. Use measured print check lines or check two nearly perpendicular ruler spans on each grid.");
      const {points,map}=calibratedTrace(active.landmarks,active.marks,width,height,true,active.grid);
      const edgePixels=active.points;
      const hash=active.hash;
      let edge=null;
      if(edgePixels.length && (!firstPhotoPose||firstPhotoPose.edge)){
        if(edgePixels.length<3||edgePixels.length>1600)throw Error("Trace the complete cut edge before comparing outlines.");
        checkTrace(edgePixels);
        edge=edgePixels.map(map);
        const span=bounds(edge);
        if(span.width>2000||span.height>2000)throw Error("The calibrated outline exceeds 2,000 mm.");
        checkTrace(edge);
      }
      const coverage=active.grid?.evidence([...active.landmarks,...edgePixels],edge?edgePixels:[],Boolean(edge));
      if(coverage?.heldOutMaxMm>photoPoseTolerance)
        throw Error("This photo's grid missed a held-back point by "+coverage.heldOutMaxMm.toFixed(2)+
          " mm. Recalibrate before comparing views.");
      const outside=coverage?.unbracketedPoints??0;
      const gridGaps=coverage?.gridGapSamples??0;
      const centerPixels=active.holes.map(hole=>hole.point);
      const centerCoverage=active.grid?.evidence(centerPixels);
      const centersSupported=!centerCoverage?.unbracketedPoints&&!centerCoverage?.gridGapSamples;
      const centerCount=centerPixels.length;
      const centers=centersSupported&&centerCount<=2048?centerPixels.map(map):[];
      const diameters=centers.map((_,index)=>{
        const rims=active.holes[index].diameter;
        if(rims?.length!==4||!active.grid)return null;
        try{return measureGridHole({...active.grid,map},rims).diametersMm.sort((a,b)=>a-b);}
        catch{return null;}
      });
      const closedCuts=active.interiorCuts.filter(cut=>cut.closed);
      const slotPixels=closedCuts.length===1?closedCuts[0].points:null;
      const slotCoverage=slotPixels&&active.grid?.evidence(slotPixels,slotPixels,true);
      const usableSlotScale=active.grid||card?.printedSpansMm;
      const mappedSlot=slotPixels&&usableSlotScale&&!slotCoverage?.unbracketedPoints&&
        !slotCoverage?.gridGapSamples?slotPixels.map(map):null;
      const slot=mappedSlot&&edge&&owned.fitsPhotoInteriorPath({points:edge,closed:true},
        {kind:"outline",points:mappedSlot,closed:true})?mappedSlot:null;
      if(!firstPhotoPose){
        comparePhotoLandmarks(points,points);
        firstPhotoPose={hash,file:active.file,name:active.name,image:active.image,points,edge,outside,gridGaps,scaleChecked,
          centers,centersSupported,centerCount,diameters,slot,slotCount:closedCuts.length,
          edgePixels:edge?clone(edgePixels):null};
        draw();message("First view saved. Open a different photo of the same piece, calibrate it, and mark the same four landmarks."+
          (edge?" Trace the full edge in the second photo too.":"")+
          (outside?" Some first-view points are outside the grid controls.":"")+
          (gridGaps?" Some first-view landmarks or outline segments lack nearby measured grid points.":""));
        return;
      }
      const inGridHull=!outside&&!firstPhotoPose.outside;
      const locallySupported=!gridGaps&&!firstPhotoPose.gridGaps;
      if(!inGridHull||!locallySupported){
        const coverageMessage=!inGridHull?"Some landmarks or outline points are outside the grid controls.":
          "Some landmarks or outline segments lack nearby measured grid points.";
        message(coverageMessage+" Retake with scale controls surrounding the piece.");
        return;
      }
      const check=comparePhotoLandmarks(firstPhotoPose.points,points,oppositeFace);
      const {firstMm,secondMm,differenceMm,points:pair}=check.worstSpan;
      const details="Points "+pair.join(" and ")+" span "+firstMm.toFixed(2)+" mm and "+
        secondMm.toFixed(2)+" mm. Fourth-point error "+check.heldOutLandmarkMm.toFixed(2)+" mm.";
      const landmarksDisagree=Math.max(differenceMm,check.worstLandmarkMm)>photoPoseTolerance;
      if(!landmarksDisagree&&firstPhotoPose.edge&&!edge)
        throw Error("Trace the full cut edge in this view before comparing outlines.");
      const edgeBounds=!landmarksDisagree&&edge?comparePhotoOutlines(firstPhotoPose.edge,edge,check):null;
      const edgeDetails=edgeBounds?" Cut-edge discrepancy "+edgeBounds.lower.toFixed(2)+"–"+edgeBounds.upper.toFixed(2)+" mm.":"";
      if(landmarksDisagree||edgeBounds?.upper>photoPoseTolerance){
        const hold={imageHashes:[firstPhotoPose.hash,hash],spanDifferenceMm:differenceMm,heldOutLandmarkMm:check.heldOutLandmarkMm,
          worstLandmarkMm:check.worstLandmarkMm};
        if(edgeBounds){
          const {lower,upper,observedAt}=edgeBounds;
          hold.outlineBoundsMm={lower,upper};
          if(lower>photoPoseTolerance){
            const traces=[firstPhotoPose.edgePixels,edgePixels];
            hold.outlineHotspotsPx=observedAt.map((at,index)=>tracePosition(traces[index],at));
          }
        }
        for(const key of [firstPhotoPose.hash,hash])photoPoseFailures.set(key,hold);
        applyKnownPhotoHolds();draw();
        message((edgeBounds?"Cut edges could differ by more than 0.45 mm. ":"Views disagree. ")+
          details+edgeDetails+(hold.outlineHotspotsPx?" Inspect the red ring on either original photo.":"")+
          " "+photoPoseDraftNotice);
        return;
      }
      const firstCenters=firstPhotoPose.centers;
      const firstCenterCount=firstPhotoPose.centerCount;
      let centerDetails="";
      let unmatchedOpeningCenters=null;
      if(firstCenterCount||centerCount){
        if(!firstCenterCount||!centerCount)
          centerDetails=" Mark opening centers in both photos to compare them.";
        else if(!centersSupported||!firstPhotoPose.centersSupported)
          centerDetails=" Some marked centers lack nearby measured grid points.";
        else if(Math.max(firstCenterCount,centerCount)>2048)
          centerDetails=" Compare at most 2,048 marked centers per piece.";
        else{
          const {matched,unmatchedFirst,unmatchedSecond,uniquePairs,unmatchedSecondIndices}=
            compareMarkedPhotoCenters(firstCenters,centers,check);
          if(unmatchedFirst&&unmatchedSecond)unmatchedOpeningCenters=[unmatchedFirst,unmatchedSecond];
          centerDetails=" "+matched+" marked centers match within 0.45 mm."+
            (unmatchedFirst||unmatchedSecond?" Unmatched marks: "+unmatchedFirst+" in the first photo and "+
              unmatchedSecond+" in the second. Check for openings you have not marked.":"");
          const diameterDifferences=uniquePairs.flatMap(([a,b])=>{
            const first=firstPhotoPose.diameters[a], second=diameters[b];
            if(first===null||second===null)return [];
            // The camera and mark order can rotate between views. Compare the
            // shorter and longer spans separately so their mean cannot hide drift.
            const difference=Math.max(Math.abs(first[0]-second[0]),Math.abs(first[1]-second[1]));
            return [{index:b,difference}];
          });
          const diameterDisagreements=diameterDifferences.filter(row=>row.difference>photoDiameterTolerance);
          if(diameterDisagreements.length){
            const hold={imageHashes:[firstPhotoPose.hash,hash],spanDifferenceMm:differenceMm,
              heldOutLandmarkMm:check.heldOutLandmarkMm,worstLandmarkMm:check.worstLandmarkMm,
              holeDiameterDifferenceMm:Math.max(...diameterDisagreements.map(({difference})=>difference))};
            for(const key of hold.imageHashes)if(!photoPoseFailures.has(key))photoPoseFailures.set(key,hold);
            applyKnownPhotoHolds();
          }
          if(unmatchedSecondIndices.length||diameterDisagreements.length){
            active.centerCheck={grid:active.grid,signature:photoPoseSignature(active),
              center:unmatchedSecondIndices.map(index=>centerPixels[index]),
              diameter:diameterDisagreements.map(({index})=>centerPixels[index])};
            draw();
          }
          if(diameterDifferences.length){
            const count=diameterDifferences.length;
            const mismatches=diameterDisagreements.length;
            const tolerance=photoDiameterTolerance.toFixed(2)+" mm.";
            centerDetails+=" Compared "+count+(count===1?" two-axis diameter.":" two-axis diameters.")+
              (mismatches?" "+mismatches+(mismatches===1?" differs":" differ")+" by more than "+tolerance:
                " All compared diameters agree within "+tolerance);
          }
          centerDetails+=" Check the full opening count"+
            (diameterDifferences.length<matched?" and any remaining rim sizes":"")+" separately.";
        }
      }
      let slotDetails="";
      let slotDisagrees=false;
      if(firstPhotoPose.slotCount||closedCuts.length){
        const comparison=firstPhotoPose.slot&&slot?compareLongPhotoSlots(firstPhotoPose.slot,slot,check):null;
        if(comparison){
          const mm=(key)=>[comparison.first,comparison.second].map(value=>value[key].toFixed(2)).join(" and ")+" mm";
          slotDetails=" Slot review reports median opening widths of "+mm("medianGap")+", enclosing widths of "+mm("enclosingWidth")+
            ", centerline bow "+mm("bow")+". Largest opening-width difference across "+comparison.sections+
            " shared sections "+comparison.largestGapDifference.toFixed(2)+" mm.";
          const bounds=comparePhotoOutlines(firstPhotoPose.slot,slot,check);
          const slotDifference=Math.max(bounds.upper,comparison.largestGapDifference);
          slotDetails+=" Full slot rim discrepancy "+bounds.lower.toFixed(2)+"–"+bounds.upper.toFixed(2)+" mm.";
          if(slotDifference>photoPoseTolerance){
            const hold={imageHashes:[firstPhotoPose.hash,hash],spanDifferenceMm:differenceMm,
              heldOutLandmarkMm:check.heldOutLandmarkMm,worstLandmarkMm:check.worstLandmarkMm,
              slotRimDifferenceMm:slotDifference};
            for(const key of hold.imageHashes)if(!photoPoseFailures.has(key))photoPoseFailures.set(key,hold);
            applyKnownPhotoHolds();
            slotDisagrees=true;
            draw();
          }
        }else{
          slotDetails=" To compare an opening, keep one matching long slot traced inside the full piece in each measured view.";
        }
      }
      const result=(oppositeFace?"Front-to-back comparison. Confirm both faces are of the same marked piece. ":"")+
        "Landmarks agree within 0.45 mm. "+details+
          (edgeBounds?" Both full traces agree within 0.45 mm."+edgeDetails+
            (centerDetails||" Verify the holes separately.")+slotDetails:
            centerDetails?" Verify the full cut edge separately."+centerDetails:
              " Verify the full cut edge and holes separately.");
      const measuredDiameterHold=[firstPhotoPose.hash,hash].some(key=>photoPoseFailures.get(key)?.holeDiameterDifferenceMm);
      if(unmatchedOpeningCenters){
        const hold={imageHashes:[firstPhotoPose.hash,hash],spanDifferenceMm:differenceMm,
          heldOutLandmarkMm:check.heldOutLandmarkMm,worstLandmarkMm:check.worstLandmarkMm,unmatchedOpeningCenters};
        for(const key of hold.imageHashes)if(!photoPoseFailures.has(key))photoPoseFailures.set(key,hold);
        applyKnownPhotoHolds();
        draw();
      }
      const earlierCenterHold=!unmatchedOpeningCenters&&[firstPhotoPose.hash,hash]
        .some(key=>photoPoseFailures.get(key)?.unmatchedOpeningCenters);
      message(result+(measuredDiameterHold?" "+diameterDraftNotice:"")+
        (slotDisagrees?" "+slotDraftNotice:"")+
        (unmatchedOpeningCenters?" "+openingCenterDraftNotice:"")+
        (earlierCenterHold?" Cut export is still on hold from an earlier center comparison. Use two new flat photos.":"")+
        (localDxf?"":" Use the local launcher to check for crops of the same capture."));
    }catch(error){if(photo===active&&firstPhotoPose===baseline&&request===photoRequest)message(error.message);}
  };
  by("trace").onclick=()=>{
    mode="trace";photo.points=[];photo.assistedOutline=false;
    if(!photo.needsManualOutline){
      photo.openingSuggestions=[];photo.keptOpenings=new Set();photo.showOpeningSuggestions=false;
      photo.uncertainOpeningIndices=new Set();
      photo.edgeConnectionIndices=new Set();
    }
    photo.holes=photo.holes.filter(hole=>!hole.suggestedCenter);
    draw();
    message("Click around the outline.");
  };
  function beginPhotoCut(closed){
    photo.interiorTrace={closed,points:[]};
    mode="interior-cut";
    draw();
    message(closed?"Trace around the complete bare slot. The last point connects to the first.":
      "Trace from one visible slit tip to the other. Keep the two ends open.");
  }
  by("tracePhotoSlit").onclick=()=>beginPhotoCut(false);
  by("tracePhotoSlot").onclick=()=>beginPhotoCut(true);
  by("savePhotoCut").onclick=()=>{
    const trace=photo.interiorTrace;
    try{
      checkTrace(trace.points,trace.closed);
      photo.interiorCuts.push(trace);
      photo.interiorTrace=null;mode="";draw();
      message("Interior cut kept. Close the outline to check it against the measured scale.");
    }catch(error){message(error.message);}
  };
  by("removePhotoCut").onclick=()=>{
    if(photo.interiorTrace)photo.interiorTrace=null;
    else photo.interiorCuts.pop();
    mode="";draw();message("Last interior cut trace removed.");
  };
  by("tracePhotoStitch").onclick=()=>{
    photo.stitchTrace=[];
    mode="stitch-trace";draw();
    message("Click along the visible stitching, then keep the stitch trace.");
  };
  by("savePhotoStitch").onclick=()=>{
    try{
      checkTrace(photo.stitchTrace,false);
      const paths=[...photo.stitchPaths,photo.stitchTrace];
      if(!validStitchPaths(paths,photo.points,xy=>Array.isArray(xy)&&xy.length===2&&xy.every(finite)))
        throw Error("Keep the stitch trace inside the leather outline.");
      photo.stitchPaths=paths;photo.stitchTrace=null;mode="";draw();
      message("Stitch trace kept as a photo observation.");
    }catch(error){message(error.message);}
  };
  by("removePhotoStitch").onclick=()=>{
    if(photo.stitchTrace)photo.stitchTrace=null;
    else photo.stitchPaths.pop();
    mode="";draw();message("Last stitch trace removed.");
  };
  by("tracePhotoInsertSeam").onclick=()=>{
    photo.insertTrace=[];
    mode="insert-trace";draw();
    message("Click around the filled insert, then keep the seam. The last point joins the first.");
  };
  by("keepPhotoInsertSeam").onclick=()=>{
    const seams=[...photo.insertSeams,photo.insertTrace];
    const point=xy=>Array.isArray(xy)&&xy.length===2&&xy.every(finite);
    if(!validPixelRims(seams,photo.points,point)){
      message("Keep each insert seam closed, simple and inside the leather outline.");
      return;
    }
    photo.insertSeams=seams;photo.insertTrace=null;mode="";draw();
    message("Insert seam kept. Add the piece to a photo review.");
  };
  by("removePhotoInsertSeam").onclick=()=>{
    if(photo.insertTrace)photo.insertTrace=null;
    else photo.insertSeams.pop();
    mode="";draw();message("Last insert seam removed.");
  };
  by("suggestPhotoOutline").onclick=()=>{
    mode="suggest-outline";photo.suggestionCorners=[];draw();
    message("Click two opposite corners of a box around the whole piece. Leave some background inside the box.");
  };
  by("suggestMarkedPhotoEdge").onclick=()=>{
    mode="suggest-marked-edge";photo.suggestionCorners=[];draw();
    message("Mark four approximate corners in order around the visible cut. Include background beyond every edge.");
  };
  by("reviewPhotoOpenings").onclick=()=>{
    mode="";
    if(photo.openingSuggestions.length>64){
      draw();message("Too many candidate rims in this trace. Use a clearer photo to separate openings from surface marks.");
      return;
    }
    photo.showOpeningSuggestions=!photo.showOpeningSuggestions;
    draw();
    if(photo.showOpeningSuggestions)
      message(photo.edgeConnectionIndices?.size?
        "A possible opening connects to the outer edge in another reading. Keep it for review and check the flat piece before joining.":
        "Review each opening. A dark rim needs a bare or backlit view to verify the through-cut.");
  };
  by("addPhotoReviewPiece").onclick=()=>{
    try{
      if(photo.stitchTrace)throw Error("Keep or remove the current stitch trace before adding this piece.");
      if(photo.insertTrace)throw Error("Keep or remove the current insert seam before adding this piece.");
      if(photo.interiorTrace||photo.interiorCuts.length)
        throw Error("Apply the measured cuts or remove them before adding an unscaled review piece.");
      if(photo.reviewParts.length>=32)throw Error("This review already contains 32 pieces.");
      const outline=clone(photo.points);
      if(outline.length<3)throw Error("Trace the full outline of this piece first.");
      checkTrace(outline);
      const name=by("photoReviewPieceName");
      const label=name.value.trim()||"Piece "+(photo.reviewParts.length+1);
      if(photo.reviewParts.some(part=>part.label===label))throw Error("Use a different name for each piece.");
      const candidate={id:"candidate",points:outline,kind:"outline",closed:true};
      for(const part of photo.reviewParts){
        const existing={id:"existing",points:part.outline,kind:"outline",closed:true};
        const coincident=outline.some(([x,y])=>part.outline.some(([u,v])=>Math.hypot(x-u,y-v)<1e-6));
        let overlaps;
        try{
          overlaps=owned.interiorPaths({shapes:[candidate]},existing,bounds).length||
            owned.interiorPaths({shapes:[existing]},candidate,bounds).length;
        }catch{overlaps=true;}
        if(coincident||overlaps)throw Error("This outline overlaps an added piece. Trace each separate piece once.");
      }
      const centers=photo.holes.filter(mark=>mark.point).map(mark=>[...mark.point]);
      const openingCenters=[...new Map(centers.map(point=>[point.toString(),point])).values()];
      const kept=[...(photo.keptOpenings||[])];
      const openingRims=kept.map(index=>clone(photo.openingSuggestions[index]));
      const uncertainRimIndices=kept.flatMap((index,position)=>photo.uncertainOpeningIndices?.has(index)?[position]:[]);
      const edgeConnection=kept.some(index=>photo.edgeConnectionIndices?.has(index));
      const part={label,outline,openingCenters,openingRims,edgeConnection,
        ...(photo.stitchPaths.length?{stitchPaths:clone(photo.stitchPaths)}:{}),
        ...(photo.insertSeams.length?{insertSeams:clone(photo.insertSeams)}:{}),
        ...(uncertainRimIndices.length?{uncertainRimIndices}:{})};
      const copy=[...photo.reviewParts,part];
      if(!valid(collectedPhotoProject(copy)))throw Error("Check that all feature traces stay inside the full outline.");
      photo.reviewParts=copy;
      photo.points=[];photo.holes=[];photo.holeRims=[];photo.rowStart=null;
      photo.stitchPaths=[];
      photo.insertSeams=[];
      photo.assistedOutline=false;photo.openingSuggestions=[];photo.keptOpenings=new Set();
      photo.uncertainOpeningIndices=new Set();
      photo.edgeConnectionIndices=new Set();
      photo.showOpeningSuggestions=false;photo.suggestedCenters=[];
      name.value="";mode="";draw();
      message(label+" added. Trace another visible piece or open the photo review.");
    }catch(error){message(error.message);}
  };
  by("removePhotoReviewPiece").onclick=()=>{
    const part=photo.reviewParts.pop();
    if(!part)return;
    draw();message(part.label+" removed from this review.");
  };
  function collectedPhotoProject(parts){
    const [first,...others]=parts;
    const features={outlineLabel:first.label,slitAxes:[],openingCenters:first.openingCenters,
      openingRims:first.openingRims,otherParts:others.map(({edgeConnection,...part})=>part),
      ...(first.stitchPaths?{stitchPaths:first.stitchPaths}:{}),
      ...(first.insertSeams?{insertSeams:first.insertSeams}:{}),
      ...(first.uncertainRimIndices?{uncertainRimIndices:first.uncertainRimIndices}:{})};
    const missing=[collectedScaleRequest];
    if(parts.some(part=>part.insertSeams?.length))
      missing.unshift("Photograph the loose insert and backing before assembly, with the full edges and bare openings exposed.");
    if(parts.some(part=>part.edgeConnection))
      missing.unshift("Photograph the piece flat before joining to see whether the opening connects to the outer edge. Show the whole cut and measured marks along both axes.");
    if(parts.some(part=>part.uncertainRimIndices?.length))
      missing.push("Take a bare or backlit view to verify which dark rims are through-cuts.");
    missing.push(collectedHiddenEdgesRequest);
    const review={version:1,unit:"px",name:"Photo pattern review",shapes:[],photoReview:{
      photoHashes:[photo.hash],imageSize:[photo.w,photo.h],outline:first.outline,features,missing}};
    if(photoPlaneNotice(photo.scalePlane))review.photoReview.scalePlane=photo.scalePlane;
    if(project.finishedPhoto)review.finishedPhoto=project.finishedPhoto;
    return review;
  }
  function canOpenReviewPhoto(candidate) {
    const review=candidate.photoReview;
    return candidate.unit==="px"&&Boolean(review?.imageSize&&review.photoHashes.length===1);
  }
  function canCalibrateReview(candidate) {
    const review=candidate.photoReview;
    const features=review?.features;
    return canOpenReviewPhoto(candidate)&&Boolean(!photoPlaneNotice(review.scalePlane)&&!review.composite&&!review.partialOutline&&features&&
      !features.visibleEdges?.length&&!features.preCutMarks?.length&&!features.insertSeams?.length&&
      !features.projectedOpenings?.length&&
      !features.edgeCheckSpans?.length&&
      !features.otherParts?.some(part=>part.preCutMarks?.length||part.insertSeams?.length||part.edgeCheckSpans?.length));
  }
  function calibratedDraftFromReview(active,map,attachScale) {
    const review=active.photoReview, features=review.features;
    const primary={label:features.outlineLabel||"Traced piece",outline:review.outline,
      openingCenters:features.openingCenters,openingRims:features.openingRims,
      reliefSlitCenters:features.reliefSlitCenters,
      uncertainRimIndices:features.uncertainRimIndices,slitAxes:features.slitAxes,stitchPaths:features.stitchPaths};
    const parts=[primary,...(features.otherParts||[])];
    const mapped=parts.map(part=>part.outline.map(map));
    const layout=bounds(mapped.flat());
    if(![layout.x,layout.y,layout.width,layout.height].every(finite)||
      layout.width<=0||layout.height<=0||layout.width>3000||layout.height>3000)
      throw Error("The measured layout falls outside the usable size range.");
    const shapes=parts.map((part,index)=>{
      const edge=mapped[index], pieceBounds=bounds(edge);
      const toLocal=point=>{
        const [x,y]=map(point);
        return [x-pieceBounds.x,y-pieceBounds.y];
      };
      const rims=part.openingRims||[], centers=part.openingCenters||[];
      // Sample the observed axis before mapping so a nonlinear grid can bend it.
      const slits=(part.slitAxes||[]).map(([[x1,y1],[x2,y2]])=>
        Array.from({length:7},(_,sample)=>[x1+(x2-x1)*sample/6,y1+(y2-y1)*sample/6]));
      const stitches=part.stitchPaths||[];
      const shape={id:"review-grid-"+(index+1),kind:"outline",layer:"photo draft",closed:true,
        origin:"measured-photo-draft",photoEdgeSuggested:true,photoSourceHashes:[review.photoHashes[0]],
        points:edge.map(([x,y])=>[x-layout.x,y-layout.y])};
      checkTrace(shape.points);
      if(centers.length)shape.photoCenters=centers.map(point=>({point:toLocal(point),mark:null}));
      if(part.reliefSlitCenters?.length)shape.photoReliefSlitCenters=[...part.reliefSlitCenters];
      if(rims.length)shape.photoOpenings=rims.map(rim=>rim.map(toLocal));
      if(slits.length)shape.photoSlits=slits.map(slit=>slit.map(toLocal));
      if(stitches.length)shape.photoStitchPaths=stitches.map(path=>path.map(toLocal));
      if(part.uncertainRimIndices?.length)shape.uncertainRimIndices=[...part.uncertainRimIndices];
      attachScale(shape,part.outline,centers,rims,slits,stitches);
      applyPhotoHolds(shape);
      return shape;
    });
    const evidence={draftOnly:true,pieces:parts.map((part,index)=>({
      name:part.label,outline:shapes[index].id,
      missing:[...new Set([features.partCapture?.[index],...review.missing].filter(Boolean))],
      cutHold:part.reliefSlitCenters?.length?
        "Verify the relief slit tip and its connection to the bare opening before cutting.":
        part.slitAxes?.length?
        "Verify the full slit cuts, including their tips, as well as the edge, openings and any hidden joins before cutting.":
        "Check the full edge, openings and any hidden joins against a verified capture before cutting."
    }))};
    if(features.photoJoins?.length)evidence.photoJoins=clone(features.photoJoins);
    if(features.observedJoins?.length)evidence.observedJoins=clone(features.observedJoins);
    return {version:1,unit:"mm",name:active.name,shapes,assemblyEvidence:evidence,
      ...(active.finishedPhoto?{finishedPhoto:active.finishedPhoto}:{})};
  }
  function openCalibratedReview(mapped) {
    if(!valid(mapped))throw Error("The mapped outlines, openings or slit axes are invalid. Check the photo review and scale.");
    history.push({project:clone(project),selected,edited});
    project=mapped;selected=project.shapes[0].id;preview=null;pendingMarks=null;edited=false;focusReview=false;
    showFinishedPhoto();draw();
    message("Measured review ready in millimetres. Cut export is on hold. Use Undo to return to the photo review.");
  }
  by("reviewGrid").onchange=async event=>{
    const file=event.target.files[0], active=project;
    event.target.value="";
    if(!file||!canCalibrateReview(active))return;
    const request=++reviewGridRequest;
    try{
      if(file.size>1024*1024)throw Error("Choose a grid file up to 1 MiB.");
      const packet=JSON.parse(await file.text());
      if(project!==active||request!==reviewGridRequest)return;
      const review=active.photoReview;
      if(packet?.imageSha256!==review.photoHashes[0])throw Error("This grid file belongs to a different photo.");
      const grid=readPhotoGrid(packet,...review.imageSize);
      openCalibratedReview(calibratedDraftFromReview(active,grid.map,(shape,outline,centers,rims,slits,stitches)=>{
        const coverage=grid.evidence(outline,outline,true);
        for(const check of [grid.evidence(centers),...rims.map(rim=>grid.evidence(rim,rim,true)),
          ...slits.map(slit=>grid.evidence(slit,slit)),...stitches.map(path=>grid.evidence(path,path))]){
          coverage.unbracketedPoints+=check.unbracketedPoints;
          coverage.gridGapSamples+=check.gridGapSamples;
        }
        shape.photoGrid=coverage;
      }));
    }catch(error){
      if(project===active&&request===reviewGridRequest)message(error.message);
    }
  };
  function dropReviewCard() {
    reviewCardRequest++;
    if(reviewCard)URL.revokeObjectURL(reviewCard.url);
    reviewCard=null;
  }
  by("reviewCardPhoto").onchange=async event=>{
    const file=event.target.files[0], owner=project;
    event.target.value="";
    if(!file||!canOpenReviewPhoto(owner))return;
    const request=++reviewCardRequest;
    let url;
    try{
      const hash=await photoHash(file);
      if(project!==owner||reviewCardRequest!==request)return;
      const composite=owner.photoReview.composite;
      if(hash!==owner.photoReview.photoHashes[0])throw Error(composite?
        "Reopen the exact composite image for this review.":"Reopen the exact original photograph for this review.");
      url=URL.createObjectURL(file);
      const image=new Image();
      image.src=url;
      await image.decode();
      if(project!==owner||reviewCardRequest!==request)return;
      const [width,height]=owner.photoReview.imageSize;
      if(image.naturalWidth!==width||image.naturalHeight!==height)
        throw Error("The original photo dimensions do not match this review.");
      dropReviewCard();
      reviewCard={owner,url,file,image,points:[],marking:false,rulerPoints:[],markingRulers:false};
      url=null;
      by("reviewCardWidth").value=by("reviewCardHeight").value=by("reviewCardDiagonal").value="";
      by("reviewTagSpanFirst").value=by("reviewTagSpanSecond").value="";
      draw();message(composite?"Composite image opened for inspection. Cut export remains on hold.":canCalibrateReview(owner)?
        "Original photo opened for inspection. If a scale card is visible, measure both check lines on the physical card before marking them in the photo.":
        "Original photo opened for inspection. Cut export remains on hold.");
    }catch(error){
      if(project===owner&&reviewCardRequest===request)message(error.message);
    }finally{
      if(url)URL.revokeObjectURL(url);
    }
  };
  by("cancelReviewCard").onclick=()=>{dropReviewCard();draw();};
  by("zoomReviewCard").onclick=()=>{
    if(reviewCard){reviewCard.zoom=!reviewCard.zoom;draw();}
  };
  by("markReviewCard").onclick=()=>{
    if(!reviewCard||!canCalibrateReview(project))return;
    reviewCard.points=[];reviewCard.rulerPoints=[];reviewCard.marking=true;reviewCard.markingRulers=false;draw();
    message("Click the four crosshair centers clockwise from the top left.");
  };
  by("applyReviewCard").onclick=()=>{
    if(!reviewCard||!canCalibrateReview(project)||reviewCard.points.length!==8)return;
    try{
      const spans=[Number(by("reviewCardWidth").value),Number(by("reviewCardHeight").value)];
      const diagonal=by("reviewCardDiagonal").value;
      const [width,height]=photoScale.photoCardSize(spans);
      const corners=reviewCard.points.slice(0,4), checks=reviewCard.points.slice(4);
      const map=perspective(corners,width,height);
      openCalibratedReview(calibratedDraftFromReview(project,map,(shape,outline,centers,rims,slits,stitches)=>{
        shape.photoReference=photoScale.checkPhotoCard(corners,checks,
          [...outline,...centers,...rims.flat(),...slits.flat(),...stitches.flat()],spans,
          diagonal===""?undefined:Number(diagonal));
      }));
    }catch(error){message(error.message);}
  };
  by("markReviewTagRulers").onclick=()=>{
    if(!reviewCard||!canCalibrateReview(project))return;
    reviewCard.rulerPoints=[];reviewCard.points=[];reviewCard.markingRulers=true;reviewCard.marking=false;draw();
    message("Mark both ends of the first measured ruler span at leather face height.");
  };
  by("applyReviewTagScale").onclick=async()=>{
    const capture=reviewCard, active=project;
    if(!capture||!canCalibrateReview(active)||capture.rulerPoints.length!==4)return;
    const request=++reviewGridRequest;
    const points=capture.rulerPoints;
    const spanInputs=[by("reviewTagSpanFirst"),by("reviewTagSpanSecond")];
    const spans=spanInputs.map(input=>Number(input.value));
    try{
      if(spans.some(value=>!finite(value)||value<40))throw Error("Enter both ruler spans in millimetres, at least 40 mm each.");
      const review=active.photoReview;
      const parts=[{...review.features,outline:review.outline},...(review.features.otherParts||[])];
      const coverage=parts.flatMap(part=>[...part.outline,...part.openingCenters,
        ...(part.openingRims||[]).flat(),...(part.slitAxes||[]).flat(),...(part.stitchPaths||[]).flat()]);
      const imageSha256=review.photoHashes[0];
      const evidence=new TextEncoder().encode(JSON.stringify({imageSha256,outlinePx:coverage,
        rulerSpans:spans.map((measuredMm,index)=>({measuredMm,pointsPx:points.slice(index*2,index*2+2)}))}));
      const header=new DataView(new ArrayBuffer(4));
      header.setUint32(0,evidence.length);
      const response=await fetch("/check-tag-scale",{method:"POST",
        body:new Blob([header.buffer,evidence,capture.file],{type:"application/octet-stream"})});
      const reply=await response.json();
      if(project!==active||reviewCard!==capture||request!==reviewGridRequest||capture.rulerPoints!==points||
        spanInputs.some((input,index)=>Number(input.value)!==spans[index]))return;
      if(!response.ok)throw Error(reply.error||"The automatic scale check failed.");
      const matrix=reply.cameraPixelToCardMm;
      if(reply.status!=="CALIBRATION_CHECKS_PASSED"||reply.imageSha256!==imageSha256||
        !Array.isArray(matrix)||matrix.length!==3||
        !matrix.every(row=>Array.isArray(row)&&row.length===3&&row.every(finite)))
        throw Error("The automatic scale check could not verify this photo.");
      const apply=([a,b,c],x,y)=>a*x+b*y+c;
      const map=([x,y])=>{
        const w=apply(matrix[2],x,y);
        if(!finite(w)||Math.abs(w)<1e-8)throw Error("The scale correction is unstable at this point.");
        return [apply(matrix[0],x,y)/w,apply(matrix[1],x,y)/w];
      };
      const metrics=reply.metrics;
      openCalibratedReview(calibratedDraftFromReview(active,map,shape=>{
        shape.photoTagScale={imageSha256,heldMarkerCornerMaxMm:metrics.heldMarkerCornerMaxMm,
          fitMarkerCornerMaxMm:metrics.fitMarkerCornerMaxMm,rulerErrorsMm:metrics.independentRulerErrorMm};
      }));
    }catch(error){
      if(project===active&&reviewCard===capture&&request===reviewGridRequest)message(error.message);
    }
  };
  by("openCollectedPhotoReview").onclick=()=>{
    if(!photo.reviewParts.length)return;
    if(photo.points.length||photo.insertTrace||photo.insertSeams.length){
      message("Add the current trace to the review, or clear it before opening.");return;
    }
    const next=collectedPhotoProject(photo.reviewParts);
    if(!valid(next)){message("Check the traced pieces before opening this review.");return;}
    history.push({project:clone(project),selected,edited});
    project=next;selected=null;preview=null;pendingMarks=null;edited=false;focusReview=false;
    clearPhoto();showFinishedPhoto();draw();
    message("Photo review loaded. Cut export is on hold. Use Undo to return to the previous project.");
  };
  function suggestPhotoCenters(centers,label){
    if(!photo.assistedOutline)return;
    const known=photo.holes.filter(hole=>!hole.suggestedCenter);
    const distance=Math.max(2,Math.max(photo.w,photo.h)*.002);
    const additions=centers.filter(([x,y])=>!known.some(({point})=>
      point && Math.hypot(x-point[0],y-point[1])<distance));
    photo.holes=[...known,...additions.map(point=>({point,centerOnly:true,suggestedCenter:true}))];
    mode="";draw();
    message(additions.length?
      additions.length+" possible "+label+". Check each one before keeping it.":
      "No distinct hole centers found in this outline.");
  }
  by("suggestPhotoHoleCenters").onclick=()=>suggestPhotoCenters(photo.suggestedCenters,"hole centers");
  by("suggestPhotoColorCenters").onclick=()=>suggestPhotoCenters(photo.suggestedColorCenters,"hole centers from color contrast");
  by("suggestPhotoEdgeCenters").onclick=()=>suggestPhotoCenters(photo.suggestedEdgeCenters,"stitch centers near the edge");
  by("photoHole").onclick=()=>{mode="holes";message("Set the hole diameter, then click each hole center.");};
  by("photoHoleCenterOnly").onclick=()=>{
    mode="centers";
    photo.holeRims=[];
    message("Click each visible hole center. The workbench will keep its diameter open.");
  };
  by("photoRimCenter").onclick=()=>{
    mode="rim-center";photo.holeRims=[];draw();
    message("Click opposite sides of the visible rim, then repeat across the other axis. This records a center only.");
  };
  by("photoHoleDiameter").onclick=()=>{
    if(!photo.grid&&photo.checks?.length!==4){message("Load a calibrated grid file or check the printed reference first.");return;}
    mode="diameters";photo.holeRims=[];draw();
    message(photo.grid?"Mark opposite points on one diameter, then on a perpendicular diameter of the same bare hole.":
      "Click opposite edges across a round hole.");
  };
  by("photoStitchRow").onclick=()=>{
    if(!photo.grid&&photo.marks.length!==photo.scaleCount){
      message("Calibrate the photo before suggesting stitch centers.");
      return;
    }
    mode="stitch-row";photo.rowStart=null;photo.holeRims=[];draw();
    message("Click the first visible hole and then the last visible hole of one straight row.");
  };
  by("undoPhotoStitchRow").onclick=()=>{
    const last=photo.holes.findLast(hole=>hole.stitchRow)?.stitchRow;
    if(last===undefined)return;
    photo.holes=photo.holes.filter(hole=>hole.stitchRow!==last);
    photo.rowStart=null;mode="";draw();
    message("Last suggested row removed.");
  };
  by("removePhotoCenter").onclick=()=>{
    mode="remove-photo-center";photo.rowStart=null;photo.holeRims=[];draw();
    message("Click a photo center to remove it.");
  };
  by("clearPhotoHoles").onclick=()=>{
    photo.holes=[];photo.holeRims=[];photo.rowStart=null;mode="";draw();
  };
  svg.addEventListener("click",e=>{
    captureDrawingPoint(new DOMPoint(e.clientX,e.clientY).matrixTransform(svg.getScreenCTM().inverse()));
  });
  const explorerCanvas=document.createElement("canvas");
  let explorerImage=null, explorerX=0, explorerY=0;

  function explorerPhoto(){
    // Fold marks use saved geometry until its original image is reopened.
    return reviewCard?.image ?? (foldReview ? null : photo?.image);
  }
  function syncPhotoExplorer(){
    const image=explorerPhoto()??null;
    by("photoExplorer").hidden=!image;
    if(image===explorerImage)return;
    explorerImage=image;
    explorerX=0;explorerY=0;
    by("explorerMove").value="1";
    if(image){
      by("explorerSource").textContent=
        "Original image: "+image.naturalWidth+" pixels wide by "+image.naturalHeight+
        " pixels high. X 0, Y 0 is the top left. Right increases X. Down increases Y.";
      announceExplorer("Start of image.");
    }else{
      by("explorerSource").textContent="";
      by("explorerPosition").textContent="";
    }
  }
  function explorerPixels(x,y,width=1,height=1){
    // Sample only the needed row/column strip from the decoded local image.
    explorerCanvas.width=width;explorerCanvas.height=height;
    const context=explorerCanvas.getContext("2d",{willReadFrequently:true});
    context.fillStyle="#fff";
    context.fillRect(0,0,width,height);
    context.drawImage(explorerImage,x,y,width,height,0,0,width,height);
    return context.getImageData(0,0,width,height).data;
  }
  function announceExplorer(prefix=""){
    let color="Color sample unavailable.";
    try{
      const [r,g,b]=explorerPixels(explorerX,explorerY);
      color="Red "+r+", green "+g+", blue "+b+".";
    }catch(error){
      // Coordinates remain usable when canvas sampling is unavailable.
    }
    const position=by("explorerPosition");
    const text=(prefix?prefix+" ":"")+"X "+explorerX+", Y "+explorerY+". "+color;
    if(position.textContent===text)position.replaceChildren(document.createTextNode(text));
    else position.textContent=text;
  }
  function explorerScan(dx,dy,steps){
    const start=explorerPixels(explorerX,explorerY);
    for(let offset=1;offset<=steps;){
      const length=Math.min(4096,steps-offset+1);
      const far=offset+length-1;
      const x=explorerX+dx*(dx<0?far:offset);
      const y=explorerY+dy*(dy<0?far:offset);
      const samples=explorerPixels(x,y,dx?length:1,dy?length:1);
      for(let i=0;i<length;i++){
        const sample=(dx+dy<0?length-1-i:i)*4;
        if(Math.abs(samples[sample]-start[0])>=32||
           Math.abs(samples[sample+1]-start[1])>=32||
           Math.abs(samples[sample+2]-start[2])>=32)return offset+i;
      }
      offset+=length;
    }
    return null;
  }
  function moveExplorer(dx,dy){
    if(!explorerImage)return;
    const maxX=explorerImage.naturalWidth-1,maxY=explorerImage.naturalHeight-1;
    const remaining=dx<0?explorerX:dx>0?maxX-explorerX:dy<0?explorerY:maxY-explorerY;
    if(!remaining){announceExplorer("At image edge.");return;}
    const mode=by("explorerMove").value;
    let distance=Math.min(Number(mode),remaining), note="";
    if(mode==="change"){
      try{
        const found=explorerScan(dx,dy,remaining);
        distance=found??remaining;
        note=found===null?"No color change before the image edge.":"Color change found.";
      }catch(error){
        announceExplorer("Color scan unavailable. Use one-pixel or ten-pixel movement.");
        return;
      }
    }else if(distance===remaining)note="At image edge.";
    explorerX+=dx*distance;explorerY+=dy*distance;
    announceExplorer(note);
  }
  function resetExplorer(center){
    if(!explorerImage)return;
    explorerX=center?Math.floor((explorerImage.naturalWidth-1)/2):0;
    explorerY=center?Math.floor((explorerImage.naturalHeight-1)/2):0;
    announceExplorer(center?"Center of image.":"Top left.");
  }
  function markExploredPoint(){
    if(!explorerImage||explorerImage!==explorerPhoto())return;
    const x=explorerX,y=explorerY;
    let detail="";
    const recordDetail=text=>{detail=text;};
    // Use the Workbench status for the marking result and the explorer status for navigation.
    let accepted=false;
    if(reviewCard&&!reviewCard.marking&&!reviewCard.markingRulers&&
       !(foldReview?.owner===project&&!foldReview.preview)){
      detail="Choose a marking tool for the current review first.";
    }else accepted=submitPhotoPoint(x,y,recordDetail);
    const result=accepted?"Tool accepted":"Tool declined";
    message(result+" X "+x+", Y "+y+"."+(detail?" "+detail:""));
  }
  const explorerDirections={
    ArrowLeft:[-1,0,"exploreLeft"],ArrowRight:[1,0,"exploreRight"],
    ArrowUp:[0,-1,"exploreUp"],ArrowDown:[0,1,"exploreDown"]
  };
  for(const [dx,dy,id] of Object.values(explorerDirections))by(id).onclick=()=>moveExplorer(dx,dy);
  by("exploreStart").onclick=()=>resetExplorer(false);
  by("exploreCenter").onclick=()=>resetExplorer(true);
  by("exploreMark").onclick=markExploredPoint;
  by("explorerKeys").onkeydown=event=>{
    if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
    const direction=explorerDirections[event.key];
    if(Array.isArray(direction)){
      event.preventDefault();moveExplorer(direction[0],direction[1]);
    }else if(event.key==="Home"){
      event.preventDefault();resetExplorer(false);
    }else if(event.key==="Enter"){
      event.preventDefault();if(!event.repeat)markExploredPoint();
    }
  };
  by("coordinateEntry").onsubmit=e=>{
    e.preventDefault();
    submitPhotoPoint(by("pointX").valueAsNumber,by("pointY").valueAsNumber);
  };
  function submitPhotoPoint(x,y,report=message){
    const active=reviewCard?.markingRulers||reviewCard?.marking||foldReview?.owner===project&&!foldReview.preview;
    const dimensions=active?project.photoReview?.imageSize:photo&&[photo.w,photo.h];
    if(!active&&!(photo&&mode)){report("Choose a marking tool before entering a photo point.");return false;}
    if(!dimensions||![x,y].every(Number.isFinite)||x<0||y<0||x>dimensions[0]||y>dimensions[1]){
      report("Enter X and Y inside the current photo, measured in pixels from the top left.");return false;
    }
    return captureDrawingPoint({x,y},report);
  }
  function captureDrawingPoint(point,report=message){
    if(reviewCard?.markingRulers){
      const [width,height]=project.photoReview.imageSize;
      if(point.x<0||point.y<0||point.x>width||point.y>height)return false;
      const count=reviewCard.rulerPoints.push([point.x,point.y]);
      if(count===2)report("Mark both ends of the perpendicular ruler span at leather face height.");
      if(count===4){reviewCard.markingRulers=false;report("Both ruler spans marked. Check the automatic scale.");}
      draw();return true;
    }
    if(reviewCard?.marking){
      const [width,height]=project.photoReview.imageSize;
      if(point.x<0||point.y<0||point.x>width||point.y>height)return false;
      const prompts=["Mark the horizontal check line left to right.","Mark the vertical check line top to bottom."];
      const count=reviewCard.points.push([point.x,point.y]);
      if(count===4||count===6)report(prompts[(count-4)/2]);
      if(count===8){
        reviewCard.marking=false;
        report("All eight points marked. Measure the review to check the scale.");
      }
      draw();return true;
    }
    if(foldReview?.owner===project&&!foldReview.preview){
      foldReview.marks.push([point.x,point.y]);
      if(foldReview.marks.length===1){
        draw();report("Click the other end of the same fold edge.");
        return true;
      }
      try{
        foldReview.preview=foldPhotoPreview(project.photoReview.outline,foldReview.marks);
        draw();
        report("Mirrored fold preview. Check the actual back and the bend before cutting.");
      }catch(error){
        foldReview.marks=[];
        draw();report(error.message);
        return false;
      }
      return true;
    }
    if(!photo || !mode)return false;
    const p=point;
    if(p.x<0||p.y<0||p.x>photo.w||p.y>photo.h)return false;
    if(mode==="interior-cut"){
      if(photo.interiorTrace.points.length>=512){
        report("Keep this cut trace before adding another.");
        return false;
      }
      photo.interiorTrace.points.push([p.x,p.y]);draw();return true;
    }
    if(mode==="stitch-trace"){
      if(photo.stitchTrace.length>=512){report("Keep this stitch trace before adding another.");return false;}
      photo.stitchTrace.push([p.x,p.y]);draw();return true;
    }
    if(mode==="insert-trace"){
      if(photo.insertTrace.length>=511){report("Keep this insert seam before tracing another.");return false;}
      photo.insertTrace.push([p.x,p.y]);draw();return true;
    }
    if(mode==="suggest-outline"||mode==="suggest-marked-edge"){
      const markedEdge=mode==="suggest-marked-edge";
      if(markedEdge)photo.suggestionCorners.push([p.x,p.y]);
      if(markedEdge&&photo.suggestionCorners.length<4){
        draw();report("Mark the next corner along the outside edge.");return true;
      }
      if(!markedEdge&&photo.suggestionCorners.length<2){
        photo.suggestionCorners.push([p.x,p.y]);
        if(photo.suggestionCorners.length===2){
          draw();report("Click a clear area of leather inside the box.");
        }
        return true;
      }
      mode="";
      try{
        const suggested=markedEdge?{
          points:photoOutline.suggestMarkedEdge(photo.image,photo.suggestionCorners),
          edgeVariants:[],openings:[],darkOpenings:[],edgeConnectionOpenings:[],
          centers:[],colorCenters:[],edgeCenters:[],
        }:photoOutline.suggest(photo.image,photo.suggestionCorners,[p.x,p.y]);
        const validRim=path=>{
          try{checkTrace(path);return true;}catch{return false;}
        };
        const clear=suggested.openings.filter(validRim);
        const dark=suggested.darkOpenings.filter(validRim);
        const connections=suggested.edgeConnectionOpenings.filter(validRim);
        let needsManualOutline=false;
        try{checkTrace(suggested.points);}catch(error){
          if(!connections.length)throw error;
          needsManualOutline=true;
        }
        photo.points=needsManualOutline?[]:suggested.points;
        photo.assistedOutline=!needsManualOutline;
        photo.edgeVariants=suggested.edgeVariants.filter(validRim);
        photo.needsManualOutline=needsManualOutline;
        photo.suggestedCenters=suggested.centers;
        photo.suggestedColorCenters=suggested.colorCenters;
        photo.suggestedEdgeCenters=suggested.edgeCenters;
        photo.openingSuggestions=[...clear,...dark,...connections];
        photo.uncertainOpeningIndices=new Set([...dark,...connections].map((_,i)=>clear.length+i));
        photo.edgeConnectionIndices=new Set(connections.map((_,i)=>clear.length+dark.length+i));
        photo.keptOpenings=new Set();
        photo.showOpeningSuggestions=false;
        photo.holes=photo.holes.filter(hole=>!hole.suggestedCenter);
        report(needsManualOutline?"Trace the outer edge by hand. A possible connection to the outer edge is available for review.":
          "Suggested outline ready to review. Check the edge and close the outline to make a draft.");
      }catch(error){draw();report(error.message);return false;}
    }else if(mode==="cal"){
      photo.marks.push([p.x,p.y]);
      if(photo.marks.length===photo.scaleCount){
        mode=photo.checks?"card-check":"";
        if(photo.checks)report("Click the horizontal check line’s left, then right endpoint.");
      }
    }
    else if(mode==="card-check"){
      photo.checks.push([p.x,p.y]);
      if(photo.checks.length===2)report("Click the vertical check line’s top, then bottom endpoint.");
      if(photo.checks.length===4){
        mode="";
        report("Check-line points recorded. Trace the outline and add any hole centers.");
      }
    }
    else if(mode==="shared"||mode==="shared-pixels"){
      photo.landmarks.push([p.x,p.y]);
      const pixelMode=mode==="shared-pixels";
      if(photo.landmarks.length===(pixelMode?6:4)){
        mode="";report(pixelMode?"Six shared points recorded.":"Four shared points recorded.");
      }
    }
    else if(mode==="leather-checks"){
      photo.leatherChecks.push([p.x,p.y]);
      if(photo.leatherChecks.length===2){mode="";report("Two leather points recorded.");}
    }
    else if(mode==="ruler-check"){
      photo.rulerPoints.push([p.x,p.y]);
      if(photo.rulerPoints.length===2){
        mode="";
        try {
          const grid=photo.grid, points=photo.rulerPoints;
          let map;
          if(grid){
            const support=grid.evidence(points,points,false);
            if(support.unbracketedPoints)
              throw Error("The ruler endpoints extend beyond the grid controls. Use a span inside the measured grid.");
            if(support.gridGapSamples)
              throw Error("Part of the ruler span lacks nearby measured grid points. Put scale marks around that area.");
            map=grid.map;
          }else{
            const {card,width,height}=printedReferenceMetrics(photo,points);
            if(!card.printedSpansMm)throw Error("Measure both printed check lines before checking a separate ruler span.");
            map=photoScale.projectiveScale(photo.marks,width,height);
          }
          const [[x,y],[u,v]]=points.map(map);
          const observed=Math.hypot(u-x,v-y), expected=photo.rulerExpectedMm;
          if(!finite(observed)||observed<=0)throw Error("Click two distinct ruler endpoints.");
          const check={imageSha256:photo.hash,expectedMm:expected,observedMm:observed,
            ...(grid?{}:{referenceKind:"printed-reference"})};
          const details="The "+rulerReference(check)+" measures "+observed.toFixed(2)+" mm across "+expected.toFixed(2)+" mm on the ruler.";
          if(Math.abs(observed-expected)>photoPoseTolerance){
            if(!photoRulerFailures.has(photo.hash))photoRulerFailures.set(photo.hash,check);
            applyKnownPhotoHolds();
            report(details+" "+rulerDraftNotice(photoRulerFailures.get(photo.hash)));
          }else if(photoRulerFailures.has(photo.hash)){
            report(details+" An earlier ruler disagreement still holds this photo’s exports.");
          }else{
            const direction=[(u-x)/observed,(v-y)/observed];
            const directions=photo.rulerDirections??=[];
            const hasCrossCheck=directions.some(([a,b])=>
              Math.abs(a*direction[0]+b*direction[1])<=Math.cos(75*Math.PI/180));
            if(!directions.length||hasCrossCheck&&directions.length===1){
              directions.push(direction);
              if(grid)(photo.rulerSpans??=[]).push({
                imageSha256:photo.hash,expectedMm:expected,endpointsPx:clone(points),endpointsMm:[[x,y],[u,v]],
              });
            }
            report(details+" "+(directions.length===2?
              "Two nearly perpendicular ruler spans agree within 0.45 mm. Check that the leather lies flat before comparing the cut.":
              "This span agrees within 0.45 mm. Check a second ruler span at a right angle, level with the leather face."));
          }
        } catch(error){draw();report(error.message);return false;}
      }
    }
    else if(mode==="holes"){
      const diameter=Number(by("photoHoleSize").value);
      if(!(diameter>0)||diameter>100){report("Enter a hole diameter between 0 and 100 mm.");return false;}
      photo.holes.push({point:[p.x,p.y],radius:diameter/2,
        directMeasurement:by("photoHoleSizeMeasured").checked});
    }else if(mode==="centers"){
      const point=[p.x,p.y];
      if(photo.holes.some(item=>item.point[0]===point[0]&&item.point[1]===point[1])){
        draw();
        if(report!==message)report("A center is already recorded at that point.");
        return false;
      }
      photo.holes.push({point,centerOnly:true});
    }else if(mode==="rim-center"){
      photo.holeRims.push([p.x,p.y]);
      if(photo.holeRims.length===4){
        const rims=photo.holeRims;
        photo.holeRims=[];
        try{
          const {point,searchRadius}=centerFromPhotoRims(rims);
          const nearby=photo.holes.filter(mark=>
            Math.hypot(mark.point[0]-point[0],mark.point[1]-point[1])<=searchRadius);
          if(nearby.some(mark=>!mark.centerOnly))throw Error("This hole already has a recorded diameter.");
          if(nearby.length>1)throw Error("Remove the duplicate centers and check this rim again.");
          const mark={point,centerOnly:true};
          if(nearby.length)photo.holes.splice(photo.holes.indexOf(nearby[0]),1,mark);
          else photo.holes.push(mark);
          report("Center recorded from the rim. Diameter remains unmeasured. Mark another hole or close the outline.");
        }catch(error){draw();report(error.message);return false;}
      }else if(photo.holeRims.length===2)report("Click one side of the rim across the other axis.");
      else report("Click the opposite side of the same rim.");
    }else if(mode==="remove-photo-center"){
      let nearest=-1,maxDistance=Math.max(photo.w,photo.h)*.012;
      for(const [index,mark] of photo.holes.entries()){
        if(!mark.centerOnly)continue;
        const distance=Math.hypot(p.x-mark.point[0],p.y-mark.point[1]);
        if(distance<=maxDistance){nearest=index;maxDistance=distance;}
      }
      if(nearest<0){report("Click closer to a recorded center.");return false;}
      photo.holes.splice(nearest,1);
      mode="";
      report("Photo center removed.");
    }else if(mode==="stitch-row"){
      const point=[p.x,p.y];
      if(!photo.rowStart){
        photo.rowStart=point;
        report("Click the last visible hole in the row.");
      }else{
        const start=photo.rowStart;photo.rowStart=null;mode="";
        try{
          const trace=calibratedTrace([start,point],photo.marks,
            Number(by("distance").value),Number(by("referenceHeight").value),true,photo.grid);
          const [a,b]=trace.points;
          const length=Math.hypot(b[0]-a[0],b[1]-a[1]);
          const candidates=stitchRow.suggest(photo.image,start,point,length);
          const row=(photo.stitchRowSequence??0)+1;
          photo.stitchRowSequence=row;
          const additions=candidates.filter(candidate=>!photo.holes.some(({point})=>
            Math.hypot(point[0]-candidate[0],point[1]-candidate[1])<Math.hypot(p.x-start[0],p.y-start[1])*.65/length));
          photo.holes.push(...additions.map(point=>({point,centerOnly:true,stitchRow:row})));
          if(!additions.length){
            draw();report("No new supported centers found along this row.");
            return false;
          }
          report(additions.length+(additions.length===1?" stitch center suggested.":" stitch centers suggested.")+" Review the purple marks before applying.");
        }catch(error){draw();report(error.message);return false;}
      }
    }else if(mode==="diameters"){
      const rims=photo.holeRims;
      rims.push([p.x,p.y]);
      if(rims.length===(photo.grid?4:2)){
        photo.holeRims=[];
        const point=rims.reduce(([x,y],[u,v])=>[x+u/rims.length,y+v/rims.length],[0,0]);
        try{
          if(photo.grid){
            const {center,diametersMm}=measureGridHole(photo.grid,rims);
            const nearby=photo.holes.filter(mark=>{
              const [x,y]=photo.grid.map(mark.point);
              return Math.hypot(x-center[0],y-center[1])<=photoPoseTolerance;
            });
            if(nearby.length>1)throw Error("Remove duplicate centers near the measured hole and try again.");
            if(nearby.length&&!nearby[0].centerOnly)throw Error("This hole already has a recorded diameter.");
            if(nearby.length)photo.holes.splice(photo.holes.indexOf(nearby[0]),1);
            report("Hole measured across two axes: "+diametersMm.map(n=>n.toFixed(2)).join(" and ")+
              " mm. Mark another hole or close the outline.");
          }else report("Hole recorded. Click across another hole, or close the outline.");
          photo.holes.push({point,diameter:rims});
        }catch(error){draw();report(error.message);return false;}
      }else if(rims.length===2){
        report("Mark one end of the perpendicular diameter on this hole.");
      }else{
        report("Click the opposite rim of the same hole.");
      }
    }else photo.points.push([p.x,p.y]);
    draw();
    return true;
  }
  function chosenPhotoPart() {
    const choice=by("photoPart").value;
    const part=choice===""?null:project.assemblyEvidence?.pieces[Number(choice)];
    return part?.projectedReview?null:part??null;
  }
  function offsetPhoto(part) {
    if(!part)return 0;
    let reviewBottom=0;
    for(const piece of project.assemblyEvidence.pieces){
      if(!piece.projectedReview)continue;
      const {edge,slotAxes,transferredEdges=[]}=piece.projectedReview;
      for(const path of [edge,...slotAxes,...transferredEdges]){
        for(const [,y] of path)reviewBottom=Math.max(reviewBottom,y);
      }
    }
    if(!project.shapes.length&&!reviewBottom)return 0;
    return project.shapes.reduce((bottom,shape)=>{
      if(shape.kind==="circle")return Math.max(bottom,shape.cy+shape.radius);
      const extent=bounds(shape.points);
      return Math.max(bottom,extent.y+extent.height);
    },reviewBottom)+18;
  }
  by("forgetPartialPhoto").onclick=()=>{
    const part=chosenPhotoPart();
    if(!part?.openTrace)return;
    history.push({project:clone(project),selected,edited});
    delete part.openTrace;
    edited=true;draw();message("First view cleared.");
  };
  by("usePartialPhoto").onclick=()=>{
    try {
      if(photo.reviewParts.length)throw Error("Open the current photo review or remove its added pieces first.");
      if(photo.interiorTrace||photo.interiorCuts.length)
        throw Error("Apply the measured cuts or remove them before combining partial edges.");
      if(photo.stitchTrace||photo.stitchPaths.length)
        throw Error("Save the stitching in a photo review before combining partial outlines.");
      if(photo.insertTrace||photo.insertSeams.length)
        throw Error("Save the insert seams in a photo review before combining partial outlines.");
      const hash=photo.hash;
      const part=chosenPhotoPart();
      if(!part||part.outline!==null)throw Error("Choose an unresolved assembly part for this trace.");
      if(!photo.grid&&photo.marks.length!==photo.scaleCount)throw Error("Finish marking the scale first.");
      if(photo.landmarks.length!==4)throw Error("Mark the four shared points first.");
      if(photo.assistedOutline)throw Error("Trace the visible edge by hand before joining partial photos.");
      if(photo.holes.length||photo.holeRims.length)throw Error("Clear recorded holes before combining cut edges. Measure and review holes separately.");
      const {card,width,height}=photoMetrics(photo,photo.landmarks);
      const trace=calibratedTrace(photo.points,photo.marks,width,height,true,photo.grid);
      const view={edge:trace.points,landmarks:photo.landmarks.map(trace.map),photoSourceHashes:[hash]};
      if(card)view.photoReference=card;
      applyPhotoHolds(view);
      if(photo.grid)view.grid=photo.grid.evidence([...photo.points,...photo.landmarks],photo.points);
      if(!validPhotoArc(view))throw Error("Trace a visible edge and mark four distinct shared points.");
      if(!part.openTrace){
        history.push({project:clone(project),selected,edited});
        part.openTrace=view;
        edited=true;clearPhoto();draw();
        message("First edge saved. "+partialEdgeCaptureStep(part));
        return;
      }
      const result=joinPhotoArcs(part.openTrace,view);
      const id="trace-"+globalThis.crypto.randomUUID(), extent=bounds(result.points), offset=offsetPhoto(part);
      const outline={id,kind:"outline",layer:"photo draft",closed:true,origin:"measured-photo-draft",
        points:result.points.map(([x,y])=>[x-extent.x,y-extent.y+offset]),
        photoJoin:{gapMm:result.joinGapMm,heldOutLandmarkMm:result.heldOutLandmarkMm,overlapTrimMm:result.overlapTrimMm,
          gridChecks:[part.openTrace.grid??null,view.grid??null]}};
      const cards=[part.openTrace.photoReference??null,view.photoReference??null];
      if(cards.some(Boolean))outline.photoJoin.cardChecks=cards;
      outline.photoSourceHashes=[...(part.openTrace.photoSourceHashes||[]),hash];
      const hold=part.openTrace.photoPoseHold??view.photoPoseHold;
      if(hold)outline.photoPoseHold=hold;
      const rulerHold=part.openTrace.photoRulerHold??view.photoRulerHold;
      if(rulerHold)outline.photoRulerHold=rulerHold;
      const piece=owned.makePiece({...project,shapes:[...project.shapes,outline]},id,[],checkTrace);
      preview={changes:[outline],selected:id,addOwnedPiece:piece,assemblyPart:part};
      clearPhoto();draw();message("Joined draft is ready to apply. Largest join gap "+result.joinGapMm.toFixed(2)+
        " mm. Fourth-point error "+result.heldOutLandmarkMm.toFixed(2)+" mm."+
        (outline.photoJoin.gridChecks.some(info=>info?.unbracketedPoints||info?.gridGapSamples)?
          " Cut export is on hold because some edges lack nearby scale marks.":"")+
        (hold?" "+poseDraftNotice(hold):"")+(rulerHold?" "+rulerDraftNotice(rulerHold):""));
    }catch(error){message(error.message);}
  };
  by("finish").onclick=()=>{
    try{
      const planeNotice=photoPlaneNotice(photo?.scalePlane);
      if(planeNotice)throw Error(planeNotice);
      if(photo.reviewParts.length)throw Error("Open the current photo review or remove its added pieces first.");
      if(photo.interiorTrace)throw Error("Keep or remove the current cut trace before closing the outline.");
      if(photo.stitchTrace)throw Error("Keep or remove the current stitch trace before closing the outline.");
      if(photo.insertTrace||photo.insertSeams.length)
        throw Error("Add the piece to a photo review to preserve the insert seams before measuring cuts.");
      const cuts=photo.interiorCuts;
      if(cuts.length&&(photo.assistedOutline||photo.keptOpenings?.size))
        throw Error("Use a hand-traced outline and clear review-only openings before applying measured cuts.");
      if([...(photo.keptOpenings||[])].some(index=>photo.uncertainOpeningIndices?.has(index)))
        throw Error([...photo.keptOpenings].some(index=>photo.edgeConnectionIndices?.has(index))?
          "Keep this possible opening in a photo review until a flat view before joining shows its connection to the outer edge.":
          "Keep dark rims in a photo review until a bare or backlit view verifies the through-cut.");
      const hash=photo.hash;
      if(!photo.grid&&photo.scaleCount===4 && photo.marks.length!==4)throw Error("Finish marking all four reference corners.");
      if(photo.holeRims.length)throw Error(mode==="rim-center"?"Finish marking all four points for this center.":
        photo.grid?"Mark all four rim points to finish measuring the hole.":
        "Mark the opposite rim to finish measuring the hole.");
      if(mode==="stitch-row"&&photo.rowStart)throw Error("Mark the last visible hole in the row.");
      if(photo.holes.some(hole=>hole.diameter?.length===4)&&!photo.grid)
        throw Error("Reload the calibrated grid used to measure the hole rims, or clear and remeasure the holes.");
      if(photo.grid&&photo.holes.some(hole=>hole.diameter?.length===2))
        throw Error("Remeasure the printed-reference holes using two diameters on the calibrated grid.");
      if(!photo.grid&&!photo.checks&&photo.holes.some(hole=>hole.diameter))
        throw Error("Measuring hole rims requires a calibrated grid or the printed reference check.");
      const {card,width,height}=photoMetrics(photo);
      if(cuts.length&&!photo.grid&&!card?.printedSpansMm)
        throw Error("Use a measured grid or enter both measured printed check lines before applying interior cuts.");
      const trace=calibratedTrace(photo.points,photo.marks,width,height,false,photo.grid);
      const part=chosenPhotoPart();
      if(project.assemblyEvidence&&(!part||part.outline!==null))
        throw Error("Choose an unresolved assembly part for this trace.");
      const offset=offsetPhoto(part);
      const id="trace-"+globalThis.crypto.randomUUID();
      const outline={id,kind:"outline",layer:"photo draft",closed:true,
        points:trace.points.map(([x,y])=>[x,y+offset]),origin:"measured-photo-draft",photoSourceHashes:[hash]};
      if(photo.assistedOutline){
        outline.photoEdgeSuggested=true;
        if(photo.edgeVariants?.length===2){
          const alternatives=photo.edgeVariants.map(points=>points.map(trace.map));
          try{
            outline.photoEdgeColorSpreadMm=comparePhotoOutlines(...alternatives,{map:point=>point}).lower;
          }catch{
            // Perspective or local calibration can make an alternate edge unusable.
          }
        }
      }
      const openings=[...(photo.keptOpenings||[])].map(index=>photo.openingSuggestions[index]);
      if(openings.length){
        outline.photoOpenings=openings.map(path=>path.map(trace.map));
        if(!validPhotoOpenings(outline))throw Error("Keep only visible openings fully inside the traced piece.");
      }
      if(photo.stitchPaths.length){
        outline.photoStitchPaths=photo.stitchPaths.map(path=>path.map(trace.map));
        if(!validMeasuredStitchPaths(outline))throw Error("Keep each stitch trace inside the measured leather outline.");
      }
      applyPhotoHolds(outline);
      if(card)outline.photoReference=card;
      if(photo.grid){
        outline.photoGrid=photo.grid.evidence([...photo.points,
          ...openings.flat(),...photo.holes.flatMap(mark=>mark.diameter||[mark.point])],photo.points,true);
        if(photo.rulerSpans?.length){
          outline.photoGrid.independentRulerSpans=clone(photo.rulerSpans);
          outline.photoGrid.rulerMapping=photo.grid.rulerMapping;
        }
      }
      const interior=cuts.map((cut,index)=>{
        const path={id:id+"-cut-"+index,kind:"outline",layer:"photo draft",closed:cut.closed,
          points:cut.points.map(trace.map).map(([x,y])=>[x,y+offset]),
          origin:"measured-photo-interior",photoSourceHashes:[hash]};
        checkTrace(path.points,path.closed);
        if(!owned.fitsPhotoInteriorPath(outline,path))
          throw Error("Trace each interior cut wholly inside the piece, clear of its outer edge.");
        if(photo.grid){
          const coverage=photo.grid.evidence(cut.points,cut.points,cut.closed);
          outline.photoGrid.unbracketedPoints+=coverage.unbracketedPoints;
          outline.photoGrid.gridGapSamples+=coverage.gridGapSamples;
        }
        return path;
      });
      if(interior.length&&outline.photoGrid&&
          (outline.photoGrid.unbracketedPoints||outline.photoGrid.gridGapSamples||
           outline.photoGrid.heldOutMaxMm>photoPoseTolerance))
        throw Error("Retake with measured grid marks around the full outline and interior cuts.");
      const centers=photo.holes.filter(mark=>mark.centerOnly).map(({point})=>({point:trace.map(point),mark:null}));
      if(centers.some(({point:[cx,cy]})=>!owned.insideWithClearance(trace.points,{cx,cy,radius:0})))
        throw Error("Each photo hole center must lie inside the traced piece.");
      if(centers.length)outline.photoCenters=centers;
      const holes=photo.holes.filter(mark=>!mark.centerOnly).map(({point,radius,diameter,directMeasurement},i)=>{
        let [cx,cy]=trace.map(point);
        let photoRim;
        if(diameter&&photo.grid){
          const checked=measureGridHole({...photo.grid,map:trace.map},diameter);
          [cx,cy]=checked.center;
          radius=checked.radius;
          photoRim={imageSha256:hash,diametersMm:checked.diametersMm,
            centerDifferenceMm:checked.centerDifferenceMm,worstMmPerPixel:checked.worstMmPerPixel};
        }else if(diameter){
          const [[x1,y1],[x2,y2]]=diameter.map(trace.map);
          radius=Math.hypot(x2-x1,y2-y1)/2;
          if(radius<.25||radius>50)throw Error("A measured hole must be 0.5–100 mm across.");
          cx=(x1+x2)/2;cy=(y1+y2)/2;
        }
        const mark={id:id+"-mark-"+i,kind:"circle",layer:"photo draft",cx,cy:cy+offset,radius};
        if(photoRim)mark.photoRim=photoRim;
        if(diameter||directMeasurement){
          const [x,y]=outline.points[0];
          mark.photoHoleMeasurement={imageSha256:hash,method:diameter?"rim":"direct",
            offsetMm:[mark.cx-x,mark.cy-y],radiusMm:radius};
        }
        return mark;
      });
      const [anchorX,anchorY]=outline.points[0];
      for(const cut of [outline,...interior]){
        cut.photoTraceMeasurement={
          imageSha256:hash,closed:cut.closed,offsetsMm:cut.points.map(([x,y])=>[x-anchorX,y-anchorY]),
        };
      }
      const changes=[outline,...holes,...interior];
      const piece=owned.makePiece({...project,shapes:project.shapes.concat(changes)},id,holes.map(h=>h.id),checkTrace);
      if(interior.length){
        piece.paths=interior.map(path=>path.id);
        outline.photoInteriorPathIds=[...piece.paths];
      }
      preview={changes,selected:id,addOwnedPiece:piece,assemblyPart:part??null};
      clearPhoto();draw();message("Trace preview is ready with "+holes.length+" recorded holes"+
        (centers.length?" and "+centers.length+" centers awaiting diameters":"")+". Confirm with Apply."+
        (interior.length?" "+interior.length+(interior.length===1?" interior cut":" interior cuts")+" kept with this piece.":"")+
        (openings.length?" "+openings.length+" observed openings kept for review.":"")+
        (card?" The reference checks agree within "+card.checkErrorMm.toFixed(2)+" mm.":"")+
        (card&&!card.printedSpansMm?" Cut export is on hold until both printed check lines are measured.":"")+
        (outline.photoGrid?.unbracketedPoints||outline.photoGrid?.gridGapSamples?
          " Cut export is on hold because some edges lack nearby scale marks.":"")+
        (outline.photoEdgeSuggested?" Cut export is on hold for the suggested outline.":"")+
        (outline.photoEdgeColorSpreadMm>photoPoseTolerance?
          " Color-based outer edge traces differ locally by about "+outline.photoEdgeColorSpreadMm.toFixed(2)+" mm.":"")+
        (outline.photoPoseHold?" "+poseDraftNotice(outline.photoPoseHold):"")+
        (outline.photoRulerHold?" "+rulerDraftNotice(outline.photoRulerHold):""));
    }catch(e){message(e.message);}
  };
  by("propose").onclick=()=>{
    try{
      const request=by("request").value.trim();
      if(/^preview (?:a )?mirrored folds*[?.!]?$/i.test(request)){
        const review=project.photoReview;
        if(project.unit!=="px"||!review||review.partialOutline||review.features?.otherParts?.length||review.comparison)
          throw Error("Open a photo review with one complete outline of the folded face.");
        if(reviewCard?.marking||reviewCard?.markingRulers)
          throw Error("Finish marking the scale before previewing the fold.");
        foldReview={owner:project,marks:[],preview:null};
        draw();message("Click both ends of the edge where the front turns into the back.");
        return;
      }
      if(/^(?:what do i need before cutting|what is missing before cutting|why can['’]t i cut this)\s*[?.!]?$/i.test(request)){
        const evidence=photoCutEvidence(project);
        message(foldReview?.preview?evidence+"\nPhotograph the actual back and the opened fold with a measured scale at the leather face.":evidence);
        return;
      }
      const joinRequest=request.match(/^(?:show (?:the )?(?:joins|seams)|what (?:joins|seams) are visible)(?:\s+for\s+(.+?))?\s*[?.!]?$/i);
      if(joinRequest){
        message(describeAssemblyJoins(project,joinRequest[1]));
        return;
      }
      const captureRequest=request.match(/^(?:what photo next|what photo do i need(?: next)?|what photo should i take(?: next)?|what should i photograph next|what measurements? (?:is|are) missing)(?:\s+for\s+(.+?))?\s*[?.!]?$/i);
      if(captureRequest){
        if(foldReview?.preview&&!captureRequest[1]){
          message("Photograph the back or both stacked edges. Keep the fold and both layers visible.");
          return;
        }
        message(nextPhotoInstruction(project,selected,captureRequest[1]));
        return;
      }
      const {action, name} = splitEditRequest(request);
      if(project.unit==="px"){
        if(/^measure\s*[.!]?$/i.test(action)) message(photographedDimensions(project.photoReview, name));
        else message("Verify physical scale before editing cut geometry. Start a new pattern to trace a calibrated photo.");
        return;
      }
      if(photo||pendingMarks)throw Error("Finish the photo trace or mark selection before editing.");
      let target=selected, namedPart;
      if(name){
        const matches=(project.assemblyEvidence?.pieces||[]).filter(part=>part.name.toLowerCase()===name.toLowerCase());
        if(matches.length!==1)throw Error("Use an exact, unique part name from the assembly list.");
        [namedPart]=matches;
        if(!namedPart.outline)throw Error(nextPhotoInstruction(project,null,namedPart.name));
        target=namedPart.outline;
      }
      if(project.shapes.find(shape=>shape.id===target)?.origin==="measured-photo-interior")
        throw Error("Select the owning piece to move its cut paths together.");
      const label=namedPart?namedPart.name+". ":"";
      const result=propose(project,target,action);
      if(result.measurement){
        const shape=project.shapes.find(s=>s.id===target);
        if(namedPart){preview=null;draw();}
        message(label+dimensionText(result.measurement,approximatePhotoScale(shape)));
        return;
      }
      preview=result;draw();
      if (result.sleeveHeights) {
        const [front, back] = result.sleeveHeights;
        message("Previewing a "+front+" mm front and "+back+" mm back with "+
          result.pairedHoles+" matching holes on each piece. Align the bottom edges.");
        return;
      }
      if (relativeWidthRequest.test(action) && !result.changes) {
        const from = bounds(project.shapes.find(shape => shape.id === target).points).width;
        const to = bounds(result.points).width;
        message(label + "Previewing width " + from.toFixed(2) + " → " + to.toFixed(2) +
          " mm. Review any seams before cutting.");
        return;
      }
      message(label+(result.photoDiameter!==undefined?"Review the diameter for photo hole "+result.photoDiameter+", then Apply.":result.ownedMove!==undefined?"Moving the outline and "+result.ownedMove+" confirmed marks together.":result.sourceSegments?"Joined "+result.sourceSegments.length+" source segments into a draft outline. The source segments and marks stay in place.":result.addPair?"Two sleeve pieces previewed with "+result.pairedHoles+" matched holes each. The top stays open. Check fit and material before cutting.":result.changes?"Both outlines previewed at "+result.width+" mm with "+result.pairedHoles+" matched holes per piece. Outline and holes remain a draft.":"Outline-only edit. Existing stitch and hardware marks stay in place. Review any seams before cutting."));
    }catch(e){preview=null;draw();message(e.message);}
  };
  by("discard").onclick=()=>{preview=null;foldReview=null;draw();message("Preview discarded.");};
  by("apply").onclick=()=>{
    if(!preview)return;
    history.push({project:clone(project),selected,edited});
    for(const shape of preview.changes||[preview]){
      const i=project.shapes.findIndex(s=>s.id===shape.id);
      if(i<0)project.shapes.push(shape);else project.shapes[i]=shape;
    }
    if(preview.addPair)project.pairs=[...(project.pairs||[]),preview.addPair];
    if(preview.addAssemblyParts){
      if(!project.assemblyEvidence)project.assemblyEvidence={draftOnly:true,pieces:[]};
      project.assemblyEvidence.pieces.push(...preview.addAssemblyParts);
    }
    if(preview.addOwnedPiece)project.ownedPieces=[...(project.ownedPieces||[])
      .filter(piece=>piece.outline!==preview.addOwnedPiece.outline),preview.addOwnedPiece];
    if(preview.assemblyPart){
      preview.assemblyPart.outline=preview.selected;
      delete preview.assemblyPart.openTrace;
    }
    selected=preview.selected||preview.id;preview=null;edited=true;draw();message("Draft edit applied.");
  };
  by("undo").onclick=()=>{
    const old=history.pop();if(!old){message("Nothing to undo.");return;}
    const current=project;
    ({project,selected,edited}=old);
    if(current.unit===project.unit){
      if(current.finishedPhoto)project.finishedPhoto=current.finishedPhoto;
      else delete project.finishedPhoto;
    }
    applyKnownPhotoHolds();preview=null;clearPhoto();showFinishedPhoto();draw();message("Edit undone.");
  };
  function download(name,content,type){
    const url=URL.createObjectURL(new Blob([content],{type})), a=document.createElement("a");
    a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  by("save").onclick=()=>{
    download("leather-workbench.json",JSON.stringify({...project,edited},null,2),"application/json");
    savedProjectStamp=JSON.stringify(project);
  };
  function startBlankPattern(){
    latestProjectImport++;
    switchProject({version:1,unit:"mm",name:"New pattern",shapes:[],labels:[]});
    message("Open a calibrated photo or describe the pattern.");
  }
  by("newPattern").onclick=startBlankPattern;
  by("newFromPhotoReview").onclick=startBlankPattern;
  by("export").onclick=()=>{
    const s=project.shapes.find(x=>x.id===selected && x.kind==="outline");
    try{
      requireReviewCutGeometry();
      if(!s)throw Error("Select an outline before exporting.");
      if(s.origin==="measured-photo-interior")throw Error("Select the owning piece to export its interior cuts.");
      owned.requireCutEvidence(project,s.id);
    }
    catch(error){message(error.message);return;}
    const piece=project.assemblyEvidence||s.photoCenters||s.photoInteriorPathIds?owned.pieceIndex(project,selected):null;
    const ids=new Set([...(piece?.marks||[]),...(piece?.paths||[])]);
    const features=project.shapes.filter(shape=>ids.has(shape.id));
    const photoDraft=owned.photoDraftSource(project)||owned.photoDraftShape(s);
    download(photoDraft?"photo-outline-DO-NOT-CUT-DRAFT.svg":"leather-outline-DRAFT.svg",
      draftSvg(s,features,photoDraft),"image/svg+xml");
  };
  by("exportPair").onclick=()=>{
    try{
      requireReviewCutGeometry();
      const pair=seam.pairFor(project,selected);
      if(pair)checkLinkedOriginal(project,reference,pair,selected,declaredWidth());
      const photoDraft=owned.photoDraftSource(project)||pair?.pieces.some(piece=>
        owned.photoDraftShape(project.shapes.find(shape=>shape.id===piece.outline)));
      download(photoDraft?"photo-pair-DO-NOT-CUT-DRAFT.svg":"leather-pair-DRAFT.svg",
        pairedDraftSvg(project,selected),"image/svg+xml");
      message("Linked draft exported.");
    }
    catch(error){message(error.message);}
  };
  function declaredWidth(){
    const text=by("expectedWidth").value.trim(), width=text?Number(text):undefined;
    if(width!==undefined&&(!(width>=10)||width>2000))throw Error("Enter a valid expected width.");
    return width;
  }
  draw();
}
