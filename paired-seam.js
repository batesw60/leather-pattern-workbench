"use strict";

function pairFor(project, id) {
  return (project.pairs || []).find(pair => pair.pieces.some(piece => piece.outline === id));
}

function registrationY(pair, box) {
  return pair.registration === "bottom" ? box.y + box.height : box.y;
}

function proposePairResize(project, id, width, bounds) {
  const pair = pairFor(project, id);
  if (!pair) throw Error("Select an explicitly linked outline first.");
  if (!Number.isFinite(width) || width < 10 || width > 2000)
    throw Error("Use a paired width between 10 and 2000 mm.");
  const shapes = new Map(project.shapes.map(shape => [shape.id, shape]));
  function resolve(piece) {
    const outline = shapes.get(piece.outline);
    if (outline?.kind !== "outline" || !outline.closed) throw Error("Linked outline missing or open.");
    const box = bounds(outline.points);
    if (box.width <= 0) throw Error("Linked outline has zero width.");
    const holes = piece.holes.map(hole => shapes.get(hole));
    if (holes.some(hole => hole?.kind !== "circle")) throw Error("Linked drill mark missing.");
    const local = holes.map(hole => [hole.cx-box.x,hole.cy-registrationY(pair,box),hole.radius]);
    return {outline,box,holes,local};
  }
  function agree(a,b) {
    return a.length === b.length && a.every((point,index) =>
      point.every((value,axis) => Math.abs(value-b[index][axis]) <= 0.05));
  }
  const [left,right] = pair.pieces.map(resolve);
  if (Math.abs(left.box.width-right.box.width)>0.05 || !agree(left.local,right.local))
    throw Error("Linked pieces have mismatched hole coordinates or widths.");
  const changes=[], projected=[];
  for(const side of [left,right]){
    const scale = width/side.box.width;
    const stretch = x => side.box.x+(x-side.box.x)*scale;
    const outline = {...side.outline,points:side.outline.points.map(([x,y])=>[stretch(x),y])};
    const holes = side.holes.map(hole=>({...hole,cx:stretch(hole.cx)}));
    for(const [i,hole] of holes.entries()){
      if (clearance(outline.points,hole.cx,hole.cy)-hole.radius<0.75 ||
        holes.slice(0,i).some(other=>Math.hypot(other.cx-hole.cx,other.cy-hole.cy)<other.radius+hole.radius+0.75))
        throw Error("That width leaves too little clearance at a linked hole.");
    }
    projected.push(holes.map(h=>[h.cx-side.box.x,h.cy-registrationY(pair,side.box),h.radius]));
    changes.push(outline,...holes);
  }
  if (!agree(...projected)) throw Error("The new hole positions no longer match.");
  return {changes, selected:id, pairedHoles:left.holes.length, width};
}

function clearance(points,x,y) {
  let distance=Infinity,inside=false;
  for(let i=0,j=points.length-1;i<points.length;j=i++){
    const [ax,ay]=points[j],[bx,by]=points[i],dx=bx-ax,dy=by-ay,l2=dx*dx+dy*dy;
    if (l2>0){
      const t=Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/l2));
      distance=Math.min(distance,Math.hypot(x-ax-t*dx,y-ay-t*dy));
    }
    if ((ay>y)!==(by>y) && x<(bx-ax)*(y-ay)/(by-ay)+ax) inside=!inside;
  }
  return inside?distance:-distance;
}

function validPairs(project) {
  if (project.pairs === undefined) return true;
  if (!Array.isArray(project.pairs)) return false;
  const used=new Set(), shapes=new Map(project.shapes.map(shape=>[shape.id,shape]));
  return project.pairs.every(pair => pair && Array.isArray(pair.pieces) && pair.pieces.length===2 &&
    (pair.registration===undefined||pair.registration==="bottom") &&
    pair.pieces.every(piece => piece && shapes.get(piece.outline)?.kind==="outline" &&
      Array.isArray(piece.holes) && piece.holes.length>=2 &&
      piece.holes.every(id=>shapes.get(id)?.kind==="circle") &&
      [piece.outline,...piece.holes].every(id=>{
        if(used.has(id))return false;
        used.add(id);return true;
      })));
}

function sleeveStitchSites(width, height, widthIntervals) {
  const inset=3, pitch=4;
  const along=(from,to,intervals=Math.ceil((to-from)/pitch))=>{
    return Array.from({length:intervals+1},(_,i)=>from+(to-from)*i/intervals);
  };
  const ys=along(inset,height-inset).slice(0,-1), xs=along(inset,width-inset,widthIntervals);
  return [...ys.flatMap(y=>[[inset,y],[width-inset,y]]),...xs.map(x=>[x,height-inset])];
}

function draftSleeve(project,width,height,bounds,frontHeight=height) {
  if(![width,height,frontHeight].every(value=>Number.isFinite(value)&&value>=30&&value<=300))
    throw Error("Use dimensions from 30 to 300 mm for a sleeve draft.");
  if(frontHeight>height)throw Error("Use a front pocket height at or below the back height.");
  if (frontHeight!==height && (project.assemblyEvidence?.pieces.length||0)>10)
    throw Error("Two sleeve parts would exceed the assembly limit of 12 parts.");
  const group="sleeve-"+globalThis.crypto.randomUUID(), changes=[], pieces=[];
  const outer=project.shapes.reduce((right,shape)=>{
    if(shape.kind==="circle")return Math.max(right,shape.cx+shape.radius);
    const box=bounds(shape.points);
    return Math.max(right,box.x+box.width);
  },-20);
  const marks=sleeveStitchSites(width,frontHeight);
  for(let side=0;side<2;side++){
    const x=outer+20+side*(width+20), outline=group+"-"+(side+1);
    const pieceHeight=side===0?frontHeight:height;
    changes.push({id:outline,kind:"outline",layer:"new draft",closed:true,
      points:[[x,0],[x+width,0],[x+width,pieceHeight],[x,pieceHeight]]});
    const holes=marks.map(([dx,y],i)=>{
      const id=outline+"-hole-"+i;
      changes.push({id,kind:"circle",layer:"stitch draft",cx:x+dx,cy:y+(pieceHeight-frontHeight),radius:0.5});
      return id;
    });
    pieces.push({outline,holes});
  }
  const result={changes,selected:pieces[0].outline,addPair:{pieces,origin:"generated-sleeve",sleeveWidthMm:width},
    pairedHoles:marks.length,width};
  if(frontHeight!==height) {
    result.addPair.registration="bottom";
    result.sleeveHeights=[frontHeight,height];
    const names=new Set((project.assemblyEvidence?.pieces||[]).map(piece=>piece.name.toLowerCase()));
    let suffix="", index=1;
    while(names.has("sleeve front"+suffix)||names.has("sleeve back"+suffix))
      suffix=" "+(++index);
    result.addAssemblyParts=pieces.map((piece,i)=>({
      name:(i===0?"Sleeve front":"Sleeve back")+suffix, outline:piece.outline, missing:[],
    }));
  }
  return result;
}

function generatedSleeveForPrint(project, pair, bounds) {
  if (pair.origin!=="generated-sleeve") return false;
  const fail=()=>{throw Error("Linked geometry does not match a generated sleeve. Reopen the original project or redraft the sleeve.");};
  const [front, back]=pair.pieces;
  const group=front.outline.match(/^(sleeve-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})-1$/i)?.[1];
  if (!group || back.outline!==group+"-2") fail();
  const shapes=new Map(project.shapes.map(shape=>[shape.id,shape]));
  const first=shapes.get(front.outline);
  const firstHole=shapes.get(front.holes[0]);
  if (!first?.closed || firstHole?.kind!=="circle") fail();
  const box=bounds(first.points);
  // Older generated sleeves retain the original 3 mm inset as a fraction
  // of the width, even after an ordinary linked resize.
  const legacy=pair.sleeveWidthMm===undefined;
  const inferred=3*box.width/(firstHole.cx-box.x);
  const originalWidth=legacy&&inferred>=30-1e-7&&inferred<=300+1e-7?
    Math.max(30,Math.min(300,inferred)):pair.sleeveWidthMm;
  if (!Number.isFinite(originalWidth)||originalWidth<30||originalWidth>300||box.height<30||box.height>300) fail();
  const intervalCount=front.holes.length-2*Math.ceil((box.height-6)/4)-1;
  const regularIntervals=(originalWidth-6)/4;
  if (legacy&&(intervalCount<Math.ceil(regularIntervals-1e-7)||intervalCount>Math.ceil(regularIntervals+1e-7))) fail();
  const sites=sleeveStitchSites(originalWidth,box.height,legacy?intervalCount:undefined);
  const near=(a,b)=>Math.abs(a-b)<=.05;
  for (const piece of pair.pieces) {
    const outline=shapes.get(piece.outline), side=bounds(outline.points);
    if (!outline.closed || outline.points.length!==4 || !near(side.width,box.width) ||
        side.height<box.height || side.height>300 || piece.holes.length!==sites.length ||
        (pair.registration!=="bottom"&&!near(side.height,box.height))) fail();
    const expected=[[0,0],[side.width,0],[side.width,side.height],[0,side.height]];
    if (!outline.points.every(([x,y],i)=>near(x-side.x,expected[i][0])&&near(y-side.y,expected[i][1]))) fail();
    if (!piece.holes.every((id,i)=>{
      if (id!==piece.outline+"-hole-"+i) return false;
      const mark=shapes.get(id), [x,y]=sites[i];
      return near(mark.cx-side.x,x*side.width/originalWidth) &&
        near(mark.cy-side.y,y+(side.height-box.height)) && near(mark.radius,.5);
    })) fail();
  }
  return true;
}

function checkPairAgainstReference(project, reference, id, width, bounds) {
  if(!reference || project.sourceSha256!==reference.sourceSha256 || project.unit!==reference.unit)
    throw Error("Choose the original reference project for this pattern.");
  const pair=pairFor(project,id);
  if(!pair)throw Error("Select a linked piece.");
  const base=new Map(reference.shapes.map(shape=>[shape.id,shape]));
  const draft=new Map(project.shapes.map(shape=>[shape.id,shape]));
  for(const piece of pair.pieces){
    const a=base.get(piece.outline), b=draft.get(piece.outline);
    if(!a?.closed||!b?.closed||a.points.length!==b.points.length)
      throw Error("Reference outline missing or changed topology: "+piece.outline);
    const before=bounds(a.points), after=bounds(b.points);
    const expectedWidth=width??before.width, scale=expectedWidth/before.width;
    const matches=(oldX,oldY,newX,newY)=>Math.hypot(
      (oldX-before.x)*scale-(newX-after.x),
      oldY-registrationY(pair,before)-(newY-registrationY(pair,after)))<=0.05;
    if(!a.points.every(([x,y],i)=>matches(x,y,...b.points[i])))
      throw Error("Outline differs from the reference or declared width: "+piece.outline);
    for(const h of piece.holes){
      const old=base.get(h), now=draft.get(h);
      if(old?.kind!=="circle"||now?.kind!=="circle"||Math.abs(old.radius-now.radius)>0.05||
        !matches(old.cx,old.cy,now.cx,now.cy))throw Error("Missing or shifted reference hole: "+h);
    }
  }
}

if(typeof module !== "undefined")module.exports={pairFor,proposePairResize,validPairs,draftSleeve,checkPairAgainstReference,generatedSleeveForPrint};
