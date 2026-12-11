"use strict";

const PHOTO_CARD_WIDTH_MM=170, PHOTO_CARD_HEIGHT_MM=180;

function projectiveScale(marks,width,height){
  if(marks.length!==4||!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)
    throw Error("Enter both reference dimensions and mark all four corners.");
  return projectiveBetween(marks,[[0,0],[width,0],[width,height],[0,height]]);
}

function projectiveBetween(marks,target){
  const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-b[1])-(b[1]-a[1])*(c[0]-b[0]);
  const clockwise=points=>points.length===4&&points.every(
    (a,i)=>cross(a,points[(i+1)%4],points[(i+2)%4])>1);
  if(!clockwise(marks))throw Error("Mark the rectangle clockwise: top left, top right, bottom right, bottom left.");
  if(target.length!==4||!target.every((a,i)=>cross(a,target[(i+1)%4],target[(i+2)%4])>0))
    throw Error("Mark the same four alignment points clockwise in both photos.");
  const matrix=[];
  for(const [index,[x,y]] of marks.entries()){
    const [u,v]=target[index];
    matrix.push([x,y,1,0,0,0,-u*x,-u*y,u],[0,0,0,x,y,1,-v*x,-v*y,v]);
  }
  for(let col=0;col<8;col++){
    let best=col;
    for(let row=col+1;row<8;row++)if(Math.abs(matrix[row][col])>Math.abs(matrix[best][col]))best=row;
    if(Math.abs(matrix[best][col])<1e-10)throw Error("Choose a larger, clearly visible reference rectangle.");
    [matrix[col],matrix[best]]=[matrix[best],matrix[col]];
    const divisor=matrix[col][col];
    matrix[col]=matrix[col].map(value=>value/divisor);
    for(let row=0;row<8;row++){
      if(row===col)continue;
      const multiplier=matrix[row][col];
      matrix[row]=matrix[row].map((value,j)=>value-multiplier*matrix[col][j]);
    }
  }
  const [a,b,c,d,e,f,g,h]=matrix.map(row=>row[8]);
  const denominator=(x,y)=>g*x+h*y+1, sign=Math.sign(denominator(...marks[0]));
  function map([x,y]){
    const w=denominator(x,y);
    if(Math.abs(w)<1e-6||Math.sign(w)!==sign)throw Error("Outline extends beyond the valid perspective correction.");
    return [(a*x+b*y+c)/w,(d*x+e*y+f)/w];
  }
  marks.forEach(map);
  return map;
}

function validPrintSpans(spans){
  return Array.isArray(spans)&&spans.length===2&&spans.every(value=>Number.isFinite(value)&&value>0);
}

function photoCardSize(printedSpansMm){
  if(printedSpansMm!==undefined&&!validPrintSpans(printedSpansMm))
    throw Error("Enter both physically measured print check lengths in millimetres.");
  const [horizontal,vertical]=printedSpansMm??[100,100];
  return [PHOTO_CARD_WIDTH_MM*horizontal/100,PHOTO_CARD_HEIGHT_MM*vertical/100];
}

function checkPhotoCard(corners,checks,outline,printedSpansMm,printedDiagonalMm){
  if(checks.length!==4)throw Error("Mark all four endpoints on the two 100 mm check lines.");
  const [width,height]=photoCardSize(printedSpansMm);
  const map=projectiveScale(corners,width,height);
  // Relative to the upper-left crosshair, corrected independently on each axis.
  const expected=[[35,199],[135,199],[181,37],[181,137]]
    .map(([x,y])=>[x*width/PHOTO_CARD_WIDTH_MM,y*height/PHOTO_CARD_HEIGHT_MM]);
  const error=(point,[x,y])=>Math.hypot(point[0]-x,point[1]-y);
  const checkErrorMm=Math.max(...checks.map((point,i)=>error(map(point),expected[i])));
  if(checkErrorMm>0.45)
    throw Error("The printed check lines disagree by "+checkErrorMm.toFixed(2)+" mm. Check print scale, camera angle, and endpoint marks.");
  let diagonalCheck;
  if(printedDiagonalMm!==undefined){
    if(!printedSpansMm||!Number.isFinite(printedDiagonalMm)||printedDiagonalMm<=0)
      throw Error("Enter both printed check lengths and the measured diagonal in millimetres.");
    const left=map(checks[0]), top=map(checks[2]);
    const errorMm=Math.abs(Math.hypot(top[0]-left[0],top[1]-left[1])-printedDiagonalMm);
    if(errorMm>0.45)
      throw Error("The measured diagonal disagrees by "+errorMm.toFixed(2)+" mm. Check both endpoints and the measurement.");
    diagonalCheck={measuredMm:printedDiagonalMm,errorMm};
  }
  let worstMmPerPixel=0;
  for(const point of outline){
    const [u,v]=map(point);
    if(u<0||v<0||u>width||v>height)
      throw Error("Keep the whole piece, including edges and openings, inside the four crosshairs.");
    worstMmPerPixel=Math.max(worstMmPerPixel,localMmPerPixel(map,point));
  }
  if(worstMmPerPixel>0.25)throw Error("The piece has fewer than four image pixels per millimetre. Use a sharper, higher-resolution photo.");
  return{checkErrorMm,worstMmPerPixel,...(printedSpansMm?{printedSpansMm:[...printedSpansMm]}:{}),
    ...(diagonalCheck?{diagonalCheck}:{})};
}

function localMmPerPixel(map,[x,y]){
  const [u,v]=map([x,y]);
  const [rightX,rightY]=map([x+1,y]);
  const [downX,downY]=map([x,y+1]);
  const a=rightX-u,b=downX-u,c=rightY-v,d=downY-v;
  const energy=a*a+b*b+c*c+d*d,determinant=a*d-b*c;
  return Math.sqrt((energy+Math.sqrt(Math.max(0,energy*energy-4*determinant*determinant)))/2);
}

if(typeof module!=="undefined")module.exports={projectiveScale,projectiveBetween,checkPhotoCard,validPrintSpans,photoCardSize,localMmPerPixel,PHOTO_CARD_WIDTH_MM,PHOTO_CARD_HEIGHT_MM};
