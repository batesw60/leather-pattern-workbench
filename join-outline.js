"use strict";

function joinOutline(project, selected, checkTrace) {
  const start=project.shapes.find(s=>s.id===selected);
  if(start?.kind!=="outline"||start.closed)throw Error("Select an open segment to find its connected outline.");
  const tolerance=0.05, bins=new Map(), endpoints=new Map();
  const key=([x,y])=>[Math.floor(x/tolerance),Math.floor(y/tolerance)];
  for(const shape of project.shapes){
    if(shape.kind!=="outline"||shape.closed||shape.layer!==start.layer)continue;
    const ends=[shape.points[0],shape.points.at(-1)].map((point,side)=>({shape,side,point}));
    endpoints.set(shape.id,ends);
    for(const end of ends){
      const cell=key(end.point).join(",");
      if(!bins.has(cell))bins.set(cell,[]);
      bins.get(cell).push(end);
    }
  }
  function mate(end){
    const [x,y]=key(end.point), matches=[];
    for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++)
      for(const other of bins.get([x+i,y+j].join(","))||[]){
        if(other.shape.id!==end.shape.id&&Math.hypot(other.point[0]-end.point[0],other.point[1]-end.point[1])<=tolerance)
          matches.push(other);
      }
    if(matches.length!==1)throw Error(matches.length?"Ambiguous branch in the source segments.":"Gap in the source segments.");
    return matches[0];
  }
  let current=endpoints.get(start.id)[0];
  const seen=new Set(), points=[];
  while(true){
    if(seen.has(current.shape.id))throw Error("The segments do not form one simple loop.");
    seen.add(current.shape.id);
    const ordered=current.side?[...current.shape.points].reverse():current.shape.points;
    for(const point of points.length?ordered.slice(1):ordered)points.push(point);
    const final=endpoints.get(current.shape.id)[1-current.side];
    const next=mate(final);
    const reverse=mate(next);
    if(reverse.shape.id!==final.shape.id||reverse.side!==final.side)throw Error("Ambiguous connection in the source segments.");
    if(next.shape.id===start.id&&next.side===0){points.pop();break;}
    current=next;
  }
  if(points.length<3)throw Error("The segments do not enclose an outline.");
  checkTrace(points);
  return {id:"joined-"+globalThis.crypto.randomUUID(),kind:"outline",closed:true,layer:"joined draft",
    points,sourceSegments:[...seen]};
}

if(typeof module!=="undefined")module.exports={joinOutline};
