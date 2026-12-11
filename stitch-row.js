"use strict";

(() => {
  const ringAngles=Array.from({length:16},(_,i)=>2*Math.PI*i/16);
  const median=values=>{
    const sorted=[...values].sort((a,b)=>a-b);
    return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
  };

  function suggest(image,start,end,lengthMm){
    const [x0,y0]=start;
    const dx=end[0]-x0,dy=end[1]-y0,length=Math.hypot(dx,dy);
    const resolution=length/lengthMm;
    if(!Number.isFinite(resolution)||resolution<2||lengthMm<3||length<6)
      throw Error("Choose a clearly visible row at two or more pixels per millimetre.");
    if(length>9000)throw Error("Mark a shorter section of the stitch row.");
    const ux=dx/length,uy=dy/length;
    const scale=Math.min(1,14/resolution);
    const ppm=resolution*scale, span=length*scale;
    const ringRadius=Math.max(3.2,ppm*1.15), halfSearch=Math.max(2.4,ppm*1.4);
    const pad=Math.ceil(halfSearch+ringRadius+3);
    const canvas=document.createElement("canvas");
    canvas.width=Math.ceil(span)+2*pad+1;
    canvas.height=2*pad+1;
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    ctx.setTransform(ux*scale,-uy*scale,uy*scale,ux*scale,
      pad-(ux*x0+uy*y0)*scale,pad+(uy*x0-ux*y0)*scale);
    ctx.drawImage(image,0,0);
    const {data,width,height}=ctx.getImageData(0,0,canvas.width,canvas.height);
    const light=(x,y)=>{
      const i=4*(Math.round(y)*width+Math.round(x));
      return x>=0&&x<width-.5&&y>=0&&y<height-.5&&data[i+3]>=250?
        .299*data[i]+.587*data[i+1]+.114*data[i+2]:NaN;
    };
    const ring=ringAngles.map(a=>[Math.cos(a)*ringRadius,Math.sin(a)*ringRadius]);
    function score(x,y){
      const center=(light(x,y)*2+light(x-.9,y)+light(x+.9,y)+light(x,y-.9)+light(x,y+.9))/6;
      const surround=ring.map(([dx,dy])=>light(x+dx,y+dy));
      if(!Number.isFinite(center)||surround.some(v=>!Number.isFinite(v)))return 0;
      const background=median(surround);
      if(center>.68*background||surround.filter(v=>v-center>=8).length<10)return 0;
      return background-center;
    }
    function refine(x,y){
      const outer=median(ring.map(([dx,dy])=>light(x+dx,y+dy)));
      const threshold=(light(x,y)+outer)*.5, radius=Math.ceil(ringRadius*1.45);
      const seen=new Set(),queue=[[x,y]];
      let sx=0,sy=0,sxx=0,sxy=0,syy=0,count=0;
      for(let i=0;i<queue.length;i++){
        const [px,py]=queue[i],key=px+":"+py;
        if(seen.has(key)||Math.hypot(px-x,py-y)>radius)continue;
        seen.add(key);
        if(!(light(px,py)<threshold))continue;
        sx+=px;sy+=py;sxx+=px*px;sxy+=px*py;syy+=py*py;count++;
        queue.push([px+1,py],[px-1,py],[px,py+1],[px,py-1]);
      }
      if(count<3)return null;
      const cx=sx/count,cy=sy/count;
      const xx=sxx/count-cx*cx,xy=sxy/count-cx*cy,yy=syy/count-cy*cy;
      const total=xx+yy,spread=Math.hypot(xx-yy,2*xy);
      if(total<=0||spread>.64*total)return null;
      return [cx,cy];
    }

    const candidates=[];
    const lengthInStrip=Math.round(span);
    for(let x=pad;x<=pad+lengthInStrip;x++){
      let best={x,y:pad,strength:0};
      for(let y=pad-Math.floor(halfSearch);y<=pad+halfSearch;y++){
        const strength=score(x,y)-.9*Math.abs(y-pad);
        if(strength>best.strength)best={x,y,strength};
      }
      candidates.push(best);
    }
    const peaks=candidates.filter(({strength},i)=>strength>=12&&
      strength>(candidates[i-1]?.strength??0)&&strength>=(candidates[i+1]?.strength??0));
    const selected=[];
    const exclusion=Math.max(3,ppm*1.4);
    for(const peak of peaks.sort((a,b)=>b.strength-a.strength)){
      if(selected.some(([x])=>Math.abs(x-peak.x)<exclusion))continue;
      const center=refine(peak.x,peak.y);
      if(center)selected.push(center);
    }
    return selected.sort((a,b)=>a[0]-b[0]).map(([x,y])=>{
      const u=(x+.5-pad)/scale,v=(y+.5-pad)/scale;
      return [x0+u*ux-v*uy,y0+u*uy+v*ux];
    });
  }

  globalThis.stitchRow={suggest};
})();

