"use strict";

const photoOutline = (() => {
  function simplify(points, tolerance) {
    if (points.length <= 2) return points;
    const [ax, ay] = points[0], [bx, by] = points.at(-1);
    const dx = bx - ax, dy = by - ay, length = dx * dx + dy * dy;
    let far = 0, index = 0;
    for (let i = 1; i < points.length - 1; i++) {
      const [x, y] = points[i];
      const t = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
      const distance = (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2;
      if (distance > far) { far = distance; index = i; }
    }
    if (far <= tolerance ** 2) return [points[0], points.at(-1)];
    return simplify(points.slice(0, index + 1), tolerance).slice(0, -1)
      .concat(simplify(points.slice(index), tolerance));
  }

  function traceComponent(mask, width, height) {
    const stride = width + 1;
    const edges = new Map();
    function add(from, to) {
      if (!edges.has(from)) edges.set(from, []);
      edges.get(from).push(to);
    }
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const p = y * width + x, v = y * stride + x;
        if (!mask[p]) continue;
        if (!mask[p - width]) add(v, v + 1);
        if (!mask[p + 1]) add(v + 1, v + 1 + stride);
        if (!mask[p + width]) add(v + 1 + stride, v + stride);
        if (!mask[p - 1]) add(v + stride, v);
      }
    }
    const direction = [1, stride, -1, -stride];
    let outline = [], area = 0;
    const inner = [];
    while (edges.size) {
      const start = edges.keys().next().value;
      let point = start, incoming = 0;
      const ring = [];
      do {
        const options = edges.get(point);
        if (!options?.length) throw Error("The suggested edge has a gap.");
        const turns = [(incoming + 1) % 4, incoming, (incoming + 3) % 4, (incoming + 2) % 4];
        const turn = turns.find(dir => options.includes(point + direction[dir]));
        const next = point + direction[turn];
        options.splice(options.indexOf(next), 1);
        if (!options.length) edges.delete(point);
        ring.push([point % stride, Math.floor(point / stride)]);
        incoming = turn;
        point = next;
      } while (point !== start);
      const signed = ring.reduce((sum, [x, y], i) => {
        const [nextX, nextY] = ring[(i + 1) % ring.length];
        return sum + x * nextY - y * nextX;
      }, 0);
      if (signed > area) { area = signed; outline = ring; }
      if (signed < 0) inner.push({ring, area: -signed / 2});
    }
    if (outline.length < 12) throw Error("The photo did not yield a complete visible outline.");
    return {outline, inner};
  }

  function darkComponents(mask, width, height, accept) {
    const centers=[];
    for (let p=0;p<mask.length;p++) {
      if (!mask[p]) continue;
      const blob=[p];
      mask[p]=0;
      let left=width, right=0, top=height, bottom=0, sumX=0, sumY=0;
      for (let i=0;i<blob.length;i++) {
        const n=blob[i], x=n%width, y=Math.floor(n/width);
        left=Math.min(left,x);right=Math.max(right,x);
        top=Math.min(top,y);bottom=Math.max(bottom,y);
        sumX+=x+.5;sumY+=y+.5;
        for (const q of [n-1,n+1,n-width,n+width]) {
          if (!mask[q]) continue;
          mask[q]=0;blob.push(q);
        }
      }
      if (accept(right-left+1,bottom-top+1,blob.length))
        centers.push([sumX/blob.length,sumY/blob.length]);
    }
    return centers;
  }

  function findCenters(pixels, width, height, outline, context) {
    const luminance = new Float32Array(width*height);
    const stride = width+1, sums = new Float64Array(stride*(height+1));
    for (let y=0;y<height;y++) {
      let row = 0;
      for (let x=0;x<width;x++) {
        const n=y*width+x, p=n*4;
        const value=.2126*pixels[p]+.7152*pixels[p+1]+.0722*pixels[p+2];
        luminance[n]=value;
        row+=value;
        sums[(y+1)*stride+x+1]=row+sums[y*stride+x+1];
      }
    }
    context.clearRect(0,0,width,height);
    context.beginPath();
    context.moveTo(...outline[0]);
    for (const point of outline.slice(1)) context.lineTo(...point);
    context.closePath();
    context.fill();
    const polygon=context.getImageData(0,0,width,height).data;
    const margin=Math.max(6,Math.min(12,Math.round(Math.min(width,height)*.08)));
    const mask=new Uint8Array(width*height);
    for (let y=margin;y<height-margin;y++) for (let x=margin;x<width-margin;x++) {
      const p=y*width+x;
      const x0=x-margin, x1=x+margin+1, y0=y-margin, y1=y+margin+1;
      const staysInside=[y0*width+x0,y0*width+x1-1,(y1-1)*width+x0,(y1-1)*width+x1-1,p]
        .every(index=>polygon[index*4+3]===255);
      if (!staysInside) continue;
      const mean=(sums[y1*stride+x1]-sums[y0*stride+x1]-sums[y1*stride+x0]+sums[y0*stride+x0])/(x1-x0)**2;
      if (mean-luminance[p] >= Math.max(19,mean*.21)) mask[p]=1;
    }
    const centers=darkComponents(mask,width,height,(w,h,area)=>
      area>=6 && Math.min(w,h)>=2 && Math.max(w,h)<=margin*2 &&
      Math.min(w,h)/Math.max(w,h)>=.48 && area/(w*h)>=.50);
    return centers.length<=80 ? centers : [];
  }

  function findColoredCenters(image, crop, outline, surfaceRgb) {
    const order=[0,1,2].sort((a,b)=>surfaceRgb[b]-surfaceRgb[a]);
    const [main, second, third]=order;
    if (surfaceRgb[main]-surfaceRgb[second]<48 || surfaceRgb[main]<145) return [];
    const [left, top, spanX, spanY]=crop;
    const scale=Math.min(1,1040/Math.max(spanX,spanY));
    const width=Math.round(spanX*scale),height=Math.round(spanY*scale);
    const canvas=document.createElement("canvas");
    canvas.width=width;canvas.height=height;
    const context=canvas.getContext("2d",{willReadFrequently:true});
    context.drawImage(image,left,top,spanX,spanY,0,0,width,height);
    const rgb=context.getImageData(0,0,width,height).data;
    context.clearRect(0,0,width,height);
    const onCanvas=([x,y])=>[(x-left)*width/spanX,(y-top)*height/spanY];
    context.beginPath();
    context.moveTo(...onCanvas(outline[0]));
    for (const point of outline.slice(1)) context.lineTo(...onCanvas(point));
    context.closePath();
    context.fill();
    const polygon=context.getImageData(0,0,width,height).data;
    const margin=Math.max(4,Math.round(width*.011));
    const reach=[0,-margin,margin,-margin*width,margin*width,
      -margin*width-margin,-margin*width+margin,margin*width-margin,margin*width+margin];
    const interior=[];
    for (let y=margin;y<height-margin;y++) for (let x=margin;x<width-margin;x++) {
      const n=y*width+x,i=n*4;
      if (rgb[i+second]>Math.min(105,Math.max(75,surfaceRgb[second]*.9)) ||
          rgb[i+third]>Math.min(105,Math.max(80,surfaceRgb[third]*.9))) continue;
      if (reach.every(offset=>polygon[(n+offset)*4+3]===255)) interior.push(n);
    }
    const trials=[.43,.50,.57].map(fraction=>{
      const mask=new Uint8Array(width*height);
      for(const p of interior) if(rgb[p*4+main]<surfaceRgb[main]*fraction) mask[p]=1;
      return darkComponents(mask,width,height,(w,h,area)=>
        area>=Math.max(6,width*height*.000017) && area<=width*height*.001 &&
        Math.min(w,h)>=2 && Math.max(w,h)<=Math.max(8,width*.04) &&
        Math.min(w,h)/Math.max(w,h)>=.38 && area/(w*h)>=.42);
    });
    const consensus=trials[1].filter(([x,y])=>[trials[0],trials[2]]
      .some(entries=>entries.some(([a,b])=>Math.hypot(x-a,y-b)<=Math.max(2,width*.004))));
    return consensus.length<=256?consensus.map(([x,y])=>[left+x*spanX/width,top+y*spanY/height]):[];
  }

  function findEdgeRows(image, crop, outline) {
    const [left, top, spanX, spanY] = crop;
    const scale = Math.min(1, 1040 / Math.max(spanX, spanY));
    const width = Math.round(spanX * scale), height = Math.round(spanY * scale);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", {willReadFrequently:true});
    context.drawImage(image, left, top, spanX, spanY, 0, 0, width, height);
    const rgba = context.getImageData(0, 0, width, height).data;
    context.clearRect(0, 0, width, height);
    const path = outline.map(([x,y]) => [(x-left)*width/spanX,(y-top)*height/spanY]);
    context.beginPath();
    context.moveTo(...path[0]);
    for (const point of path.slice(1)) context.lineTo(...point);
    context.closePath();
    context.fill();
    const mask = context.getImageData(0, 0, width, height).data;
    const size = width * height, stride = width + 1;
    const light = new Float32Array(size);
    const sums = new Float64Array(stride * (height + 1));
    const area = new Uint32Array(sums.length);
    const clearance = new Uint16Array(size);
    for (let y=0;y<height;y++) {
      let row=0, n=0;
      for (let x=0;x<width;x++) {
        const p=y*width+x, i=(y+1)*stride+x+1;
        light[p]=.2126*rgba[p*4]+.7152*rgba[p*4+1]+.0722*rgba[p*4+2];
        if (mask[p*4+3]===255) {
          row+=light[p];n++;
          clearance[p]=x>0&&y>0?1+Math.min(clearance[p-1],clearance[p-width]):1;
        }
        sums[i]=row+sums[i-stride];
        area[i]=n+area[i-stride];
      }
    }
    for (let y=height-2;y>0;y--) for (let x=width-2;x>0;x--) {
      const p=y*width+x;
      if (clearance[p]) clearance[p]=Math.min(clearance[p],1+clearance[p+1],1+clearance[p+width]);
    }
    const radius = Math.max(7, Math.min(15, Math.round(Math.min(width,height)*.045)));
    const dark = new Uint8Array(size);
    for (let y=radius;y<height-radius;y++) for (let x=radius;x<width-radius;x++) {
      const p=y*width+x;
      if (clearance[p]<4||clearance[p]>radius*3) continue;
      const a=(y-radius)*stride+x-radius, b=a+2*radius+1;
      const c=(y+radius+1)*stride+x-radius, d=c+2*radius+1;
      const mean=(sums[d]-sums[c]-sums[b]+sums[a])/(area[d]-area[c]-area[b]+area[a]);
      if (mean-light[p]>Math.max(19,mean*.16)) dark[p]=1;
    }
    const segments = [];
    let perimeter=0;
    for (const [i,[x,y]] of path.entries()) {
      const [u,v]=path[(i+1)%path.length], dx=u-x, dy=v-y, length=Math.hypot(dx,dy);
      if (!length) continue;
      segments.push({x,y,dx,dy,length,at:perimeter});
      perimeter+=length;
    }
    const spots=[];
    for (let p=0;p<size;p++) {
      if (!dark[p]) continue;
      const pixels=[p];
      dark[p]=0;
      let x0=width,x1=0,y0=height,y1=0,sx=0,sy=0;
      for (let i=0;i<pixels.length;i++) {
        const k=pixels[i], x=k%width, y=Math.floor(k/width);
        x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
        sx+=x+.5;sy+=y+.5;
        for (const j of [k-1,k+1,k-width,k+width]) if (dark[j]) {dark[j]=0;pixels.push(j);}
      }
      const w=x1-x0+1,h=y1-y0+1, count=pixels.length;
      if (count<6||Math.min(w,h)<2||Math.max(w,h)>radius*1.3||Math.min(w,h)/Math.max(w,h)<.44) continue;
      const x=sx/count,y=sy/count;
      let nearest={offset:Infinity,arc:0};
      for (const s of segments) {
        const t=Math.max(0,Math.min(1,((x-s.x)*s.dx+(y-s.y)*s.dy)/s.length**2));
        const offset=Math.hypot(x-s.x-t*s.dx,y-s.y-t*s.dy);
        if (offset<nearest.offset) nearest={offset,arc:s.at+t*s.length};
      }
      if (nearest.offset>=4&&nearest.offset<=radius*2) spots.push({...nearest,x,y,count});
    }
    const minimumRow=8;
    if (spots.length<minimumRow||spots.length>160) return [];
    spots.sort((a,b)=>a.arc-b.arc);
    const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
    const gaps=spots.map((p,i)=>distance(p,spots[(i+1)%spots.length]));
    const likely=gaps.filter(gap=>gap>=radius*.6&&gap<=radius*2.6).sort((a,b)=>a-b);
    if (likely.length<minimumRow-1) return [];
    const pitch=likely[Math.floor(likely.length/2)];
    // A local spur can land between neighboring seam marks in outline order.
    // Require the surrounding marks to agree before ignoring that spur.
    const coherent=spots.filter((spot,i)=>{
      const before=spots[(i-1+spots.length)%spots.length], after=spots[(i+1)%spots.length];
      return !(distance(before,after)<1.8*pitch&&Math.abs(before.offset-after.offset)<.35*pitch&&
        Math.min(Math.abs(spot.offset-before.offset),Math.abs(spot.offset-after.offset))>.55*pitch&&
        Math.min(distance(spot,before),distance(spot,after))<1.15*pitch);
    });
    const spaces=coherent.map((spot,i)=>distance(spot,coherent[(i+1)%coherent.length]));
    const start=(spaces.indexOf(Math.max(...spaces))+1)%coherent.length;
    const rows=[];
    let row=[];
    for (let i=0;i<coherent.length;i++) {
      const index=(start+i)%coherent.length, spot=coherent[index];
      if (row.length) {
        const previous=row.at(-1), gap=distance(spot,previous);
        if (gap<.39*pitch) {
          if (spot.count>previous.count) row[row.length-1]=spot;
          continue;
        }
        if (gap>2.1*pitch||Math.abs(spot.offset-previous.offset)>.55*pitch) {
          rows.push(row);row=[];
        }
      }
      row.push(spot);
    }
    rows.push(row);
    return rows.filter(row=>row.length>=minimumRow).flat()
      .map(({x,y})=>[left+x*spanX/width,top+y*spanY/height]);
  }

  function suggest(image, corners, sample) {
    const left = Math.floor(Math.min(corners[0][0], corners[1][0]));
    const top = Math.floor(Math.min(corners[0][1], corners[1][1]));
    const spanX = Math.ceil(Math.max(corners[0][0], corners[1][0])) - left;
    const spanY = Math.ceil(Math.max(corners[0][1], corners[1][1])) - top;
    if (spanX < 24 || spanY < 24) throw Error("Draw a larger box around the whole leather piece.");
    const factor = Math.min(1, 520 / Math.max(spanX, spanY));
    const width = Math.round(spanX * factor), height = Math.round(spanY * factor);
    const sx = Math.floor((sample[0] - left) * width / spanX);
    const sy = Math.floor((sample[1] - top) * height / spanY);
    if (sx < 5 || sy < 5 || sx >= width - 5 || sy >= height - 5)
      throw Error("Click the leather inside the box, away from the edge and holes.");
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", {willReadFrequently:true});
    context.drawImage(image,left,top,spanX,spanY,0,0,width,height);
    const rgba = context.getImageData(0,0,width,height).data;
    function color(x,y) {
      const i = (y * width + x) * 4;
      const [r,g,b] = [rgba[i],rgba[i+1],rgba[i+2]];
      return [r-g,g-b,.32*(r+g+b)/3];
    }
    function medianColor(samples) {
      return [0,1,2].map(k => samples.map(p => p[k]).sort((a,b) => a-b)[Math.floor(samples.length/2)]);
    }
    const surface = [], surfacePixels=[];
    for (let y = sy-3; y <= sy+3; y++)
      for (let x = sx-3; x <= sx+3; x++) {
        surface.push(color(x,y));
        const i=(y*width+x)*4;
        surfacePixels.push([rgba[i],rgba[i+1],rgba[i+2]]);
      }
    const foreground = medianColor(surface);
    const borders = [[],[],[],[]];
    const step = Math.max(1,Math.floor(Math.min(width,height)/32));
    for (let x = 2; x < width-2; x += step) {
      borders[0].push(color(x,2));
      borders[1].push(color(x,height-3));
    }
    for (let y = 2; y < height-2; y += step) {
      borders[2].push(color(2,y));
      borders[3].push(color(width-3,y));
    }
    const background = borders.map(medianColor);
    const closeTo = (a,b) => a.reduce((d,v,i) => d+(v-b[i])**2,0);
    if (Math.min(...background.map(c => closeTo(c,foreground))) < 80)
      throw Error("The selected leather and the background look too similar. Use a plain contrasting background or trace by hand.");
    const candidate = new Uint8Array(width*height);
    const stricter = new Uint8Array(candidate.length), looser = new Uint8Array(candidate.length);
    for (let y=1;y<height-1;y++) for (let x=1;x<width-1;x++) {
      const c = color(x,y);
      const index = y*width+x;
      const foregroundDistance = closeTo(c,foreground);
      const backgroundDistance = Math.min(...background.map(b => closeTo(c,b)));
      candidate[index] = foregroundDistance < .96 * backgroundDistance;
      stricter[index] = foregroundDistance < .72 * backgroundDistance;
      looser[index] = foregroundDistance < 1.28 * backgroundDistance;
    }
    function component(mask) {
      const region = new Uint8Array(mask.length);
      const queue = [sy*width+sx];
      region[queue[0]] = 1;
      for (let i=0;i<queue.length;i++) {
        const p = queue[i];
        for (const q of [p-1,p+1,p-width,p+width]) {
          if (!mask[q] || region[q]) continue;
          region[q] = 1;
          queue.push(q);
        }
      }
      return {region,queue};
    }
    function touchesBox(queue) {
      return queue.some(p => p%width <= 2 || p%width >= width-3 || p < 3*width || p >= (height-3)*width);
    }
    let {region,queue}=component(candidate);
    let alternateOutside=null;
    if(touchesBox(queue)&&foreground[0]>=3&&background.every(value=>foreground[0]-value[0]>=12)){
      // Warm leather on a distinctly greener background can still be joined
      // to thread in the broad color fit. Retry using the observed color axis.
      const warm=new Uint8Array(candidate.length), strict=new Uint8Array(candidate.length);
      for(let y=1;y<height-1;y++)for(let x=1;x<width-1;x++){
        const p=y*width+x, [redGreen,,light]=color(x,y);
        warm[p]=redGreen>=foreground[0]-6&&light>=foreground[2]*.64;
        strict[p]=redGreen>=foreground[0]-4&&light>=foreground[2]*.76;
      }
      const alternate=component(warm);
      if(!touchesBox(alternate.queue)&&alternate.queue.length>=width*height*.065){
        ({region,queue}=alternate);
        alternateOutside=new Uint8Array(candidate.length);
        const pending=[0];
        alternateOutside[0]=1;
        for(let i=0;i<pending.length;i++){
          const p=pending[i], x=p%width;
          for(const q of [x>0?p-1:-1,x+1<width?p+1:-1,p-width,p+width]){
            if(q<0||q>=strict.length||strict[q]||alternateOutside[q])continue;
            alternateOutside[q]=1;pending.push(q);
          }
        }
      }
    }
    if (queue.length < width*height*.065)
      throw Error("Only a small part of the leather could be separated from the background.");
    // Reject attached foreground that runs into the supplied box.
    if (touchesBox(queue))
      throw Error("The suggested edge reaches the box. Give the leather more room or remove nearby objects.");
    const {outline, inner} = traceComponent(region,width,height);
    // A tight box around a long strip can contain disconnected color regions
    // when glare cuts across the leather. A short fragment is not its edge.
    const longSide = Math.max(width,height);
    if (longSide >= 6*Math.min(width,height)) {
      const longAxis = width >= height ? 0 : 1;
      let first = longSide, last = 0;
      for (const point of outline) {
        first = Math.min(first,point[longAxis]);
        last = Math.max(last,point[longAxis]);
      }
      if (last-first < .7*longSide)
        throw Error("Only part of the strip edge was found. Tighten the box around the whole strip or trace the edge by hand.");
    }
    function simplifyRing(raw) {
      const split = Math.floor(raw.length/2);
      return simplify(raw.slice(0,split+1),1.05).slice(0,-1)
        .concat(simplify(raw.slice(split).concat([raw[0]]),1.05).slice(0,-1));
    }
    const inPhoto = ([x,y]) => [left+x*spanX/width,top+y*spanY/height];
    const points = simplifyRing(outline);
    const openings = [];
    const darkOpenings = [];
    const edgeConnectionOpenings = [];
    for (const {ring, area} of inner) {
      if (area < Math.max(9,queue.length*.00008) || area > queue.length*.25) continue;
      const [x,y] = ring.reduce(([left,top],[u,v]) => [left+u/ring.length,top+v/ring.length],[0,0])
        .map(Math.floor);
      // Use a patch well inside the candidate to distinguish exposed background
      // from dark printing and ordinary texture. The result remains a proposal.
      const radius=Math.min(2,Math.floor(Math.sqrt(area)/4));
      const offsets=Array.from({length:2*radius+1},(_,index)=>index-radius);
      const patch=offsets.flatMap(dy=>offsets.map(dx=>color(x+dx,y+dy)));
      const surfaceColor = medianColor(patch);
      if (region[y*width+x]) continue;
      const simplified = simplifyRing(ring);
      if(simplified.length<4||simplified.length>160)continue;
      if(alternateOutside?.[y*width+x]){
        edgeConnectionOpenings.push(simplified.map(inPhoto));
      }else if(Math.min(...background.map(b=>closeTo(surfaceColor,b)))<=300){
        openings.push(simplified.map(inPhoto));
      }else if(area<queue.length*.01&&surfaceColor[2]<foreground[2]-21){
        darkOpenings.push(simplified.map(inPhoto));
      }
    }
    const photoPoints=points.map(inPhoto);
    const edgeVariants = [];
    for(const mask of alternateOutside ? [] : [stricter,looser]){
      const variant=component(mask);
      if(!mask[sy*width+sx]||touchesBox(variant.queue)||variant.queue.length<width*height*.065)continue;
      try{
        edgeVariants.push(simplifyRing(traceComponent(variant.region,width,height).outline).map(inPhoto));
      }catch{
        // A failed comparison leaves the proposed edge available for manual review.
      }
    }
    const edgeRows=findEdgeRows(image,[left,top,spanX,spanY],photoPoints);
    return {points:photoPoints,edgeVariants,openings,darkOpenings,edgeConnectionOpenings,
      centers:findCenters(rgba,width,height,points,context).map(inPhoto),
      colorCenters:findColoredCenters(image,[left,top,spanX,spanY],photoPoints,medianColor(surfacePixels)),
      edgeCenters:edgeRows};
  }
  function suggestMarkedEdge(image, corners) {
    const sides=corners.map(([x,y],index)=>{
      const [u,v]=corners[(index+1)%4];
      return [u-x,v-y];
    });
    const turns=sides.map(([x,y],index)=>{
      const [u,v]=sides[(index+1)%4];
      return x*v-y*u;
    });
    if(!turns.every(turn=>turn>50)&&!turns.every(turn=>turn< -50))
      throw Error("Mark four distinct corners in order around the outside edge.");
    const x=corners.map(point=>point[0]),y=corners.map(point=>point[1]);
    const left=Math.floor(Math.min(...x)), top=Math.floor(Math.min(...y));
    const width=Math.ceil(Math.max(...x))-left, height=Math.ceil(Math.max(...y))-top;
    const margin=Math.max(8,Math.min(45,Math.round(Math.min(width,height)*.065)));
    if(Math.min(width,height)<48)
      throw Error("Use a close-up with four clearly separated corners and background outside the cut.");
    if(left-margin<0||top-margin<0||left+width+margin>image.naturalWidth||
        top+height+margin>image.naturalHeight)
      throw Error("Keep some background between the entire cut and the photo border.");
    const dx=left-margin,dy=top-margin,cropWidth=width+2*margin,cropHeight=height+2*margin;
    const scale=Math.min(1,1040/Math.max(cropWidth,cropHeight));
    const canvas=document.createElement("canvas");
    canvas.width=Math.round(cropWidth*scale);canvas.height=Math.round(cropHeight*scale);
    const context=canvas.getContext("2d",{willReadFrequently:true});
    context.drawImage(image,dx,dy,cropWidth,cropHeight,0,0,canvas.width,canvas.height);
    const pixels=context.getImageData(0,0,canvas.width,canvas.height).data;
    const pixel=(u,v)=>{
      const col=Math.round((u-dx)*scale), row=Math.round((v-dy)*scale);
      const i=(row*canvas.width+col)*4;
      return .2126*pixels[i]+.7152*pixels[i+1]+.0722*pixels[i+2];
    };
    const center=corners.reduce(([sumX,sumY],[u,v])=>[sumX+u/4,sumY+v/4],[0,0]);
    const reach=Math.floor(margin*.80*scale);
    const readings=Array.from({length:256},(_,i)=>{
      const angle=i*2*Math.PI/256,u=Math.cos(angle),v=Math.sin(angle);
      const intersection=corners.flatMap(([x1,y1],index)=>{
        const [a,b]=sides[index],x0=x1-center[0],y0=y1-center[1],denominator=u*b-v*a;
        if(Math.abs(denominator)<1e-6)return [];
        const section=(x0*v-y0*u)/denominator;
        const distance=(x0*b-y0*a)/denominator;
        return section>=0&&section<=1&&distance>0?[distance]:[];
      });
      const distance=Math.min(...intersection);
      const light=Array.from({length:2*reach+1},(_,index)=>{
        const length=distance+(index-reach)/scale;
        return pixel(center[0]+u*length,center[1]+v*length);
      });
      const candidates=light.slice(3,-3).map((value,index)=>{
        const k=index+3;
        const gradient=Math.abs((light[k+2]+light[k+3]-light[k-2]-light[k-3])/2);
        return {offset:k-reach,gradient};
      });
      return {u,v,distance,candidates};
    });
    const peaks=readings.map(reading=>reading.candidates.reduce(
      (best,entry)=>entry.gradient>best.gradient?entry:best));
    const visible=peaks.filter(peak=>peak.gradient>=6).length;
    if(visible<readings.length*.8)
      throw Error("Too much of the cut edge is faint. Use a more contrasting or backlit photo, or trace it by hand.");
    const points=readings.map(({u,v,distance,candidates},index)=>{
      const local=Array.from({length:7},(_,k)=>peaks[(index+k-3+peaks.length)%peaks.length].offset)
        .sort((a,b)=>a-b)[3];
      const coherent=candidates.filter(entry=>Math.abs(entry.offset-local)<=Math.max(2,Math.round(reach*.22)));
      const candidate=coherent.reduce((best,entry)=>entry.gradient>best.gradient?entry:best);
      const length=distance+candidate.offset/scale;
      return [center[0]+u*length,center[1]+v*length];
    });
    const middle=Math.floor(points.length/2);
    return simplify(points.slice(0,middle+1),1.6).slice(0,-1)
      .concat(simplify([...points.slice(middle),points[0]],1.6).slice(0,-1));
  }
  return {suggest,suggestMarkedEdge};
})();
