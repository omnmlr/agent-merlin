import {budget,projectPoint,random,surfacePoint,type PresenceLayout,type ResolvedQuality,type ShapeState} from './geometry.ts';
import type {DrawMetrics,Engine} from './gl.ts';
export class CanvasEngine implements Engine {
  readonly kind='canvas2d';
  #ctx:CanvasRenderingContext2D;
  #layout:PresenceLayout;
  #segments:number;
  #branches:number;
  #strands:number;
  #dust:{s:number;u:number;b:number;seed:number}[]=[];
  constructor(ctx:CanvasRenderingContext2D,quality:ResolvedQuality,layout:PresenceLayout){
    this.#ctx=ctx;this.#layout=layout;
    const caps=budget(quality,layout);
    this.#segments=layout==='compact'?38:52;this.#strands=layout==='compact'?9:14;this.#branches=caps.branches;
    const count=layout==='compact'?45:Math.min(320,caps.particles),rng=random(0x173bc481);
    for(let i=0;i<count;i++)this.#dust.push({s:rng(),u:(rng()*2-1)*1.1,b:Math.floor(rng()*caps.branches),seed:rng()});
  }
  counts():DrawMetrics{return {meshVertices:0,filamentVertices:this.#segments*this.#strands*this.#branches,particles:this.#dust.length,drawCalls:0,bufferBytes:0};}
  draw(time:number,phase:number,shape:ShapeState,dpr:number):void{
    const ctx=this.#ctx,w=ctx.canvas.width,h=ctx.canvas.height,compact=this.#layout==='compact';
    ctx.clearRect(0,0,w,h);ctx.globalCompositeOperation='lighter';
    const warm=shape.warmth;
    const tone=(alpha:number,bright=.5)=> {
      const r=Math.round(132+bright*110+warm*27),g=Math.round(151+bright*100-warm*14),b=Math.round(199+bright*55-warm*68);
      return 'rgba('+Math.min(255,r)+','+Math.min(255,g)+','+Math.min(255,b)+','+Math.max(0,Math.min(1,alpha))+')';
    };
    const point=(b:number,s:number,u:number)=>projectPoint(surfacePoint(b,s,u,time,shape),w,h,this.#layout);
    function move(p:readonly [number,number,number]){ctx.moveTo(p[0],p[1]);}
    function line(p:readonly [number,number,number]){ctx.lineTo(p[0],p[1]);}
    for(let b=this.#branches-1;b>=0;b--){
      const airy=b>=3?.35:1;
      // Translucent whole ribbon with a fold gradient.
      const a=point(b,.3,-1),z=point(b,.65,1),g=ctx.createLinearGradient(a[0],a[1],z[0]+.001,z[1]+.001);
      g.addColorStop(0,tone(.035*airy*shape.light,.25));
      g.addColorStop(.37,tone(.14*airy*shape.light,.66));
      g.addColorStop(.55,tone(.032*airy*shape.light,.3));
      g.addColorStop(.83,tone(.12*airy*shape.light,.88));
      g.addColorStop(1,tone(.02*airy*shape.light,.4));
      ctx.beginPath();
      for(let i=0;i<=this.#segments;i++){const p=point(b,i/this.#segments,-1);if(i===0)move(p);else line(p);}
      for(let i=this.#segments;i>=0;i--)line(point(b,i/this.#segments,1));
      ctx.closePath();ctx.fillStyle=g;ctx.fill();
      for(let k=0;k<this.#strands;k++){
        const u=k/(this.#strands-1)*2-1,edge=k===0||k===this.#strands-1;
        const start=point(b,0,u),crest=point(b,.5,u);
        const stroke=ctx.createLinearGradient(start[0],start[1],crest[0]+.001,crest[1]+.001);
        stroke.addColorStop(0,tone((edge?.20:.028)*airy*shape.light,.75));
        stroke.addColorStop(.55,tone((edge?.46:.075)*airy*shape.light,.95));
        stroke.addColorStop(1,tone((edge?.24:.035)*airy*shape.light,.7));
        ctx.lineWidth=Math.max(.55,dpr*(edge?(compact?1.05:1.1):.53));ctx.strokeStyle=stroke;
        ctx.beginPath();
        for(let i=0;i<=this.#segments;i++){const p=point(b,i/this.#segments,u);if(i===0)move(p);else line(p);}
        ctx.stroke();
      }
    }
    for(const dust of this.#dust){
      const s=(dust.s+phase*(.48+dust.seed*.8))%1,p=point(dust.b,s,dust.u);
      const fade=Math.min(1,s*12,(1-s)*12);
      const a=(.15+.45*Math.pow(dust.seed,3))*shape.light*fade*(dust.b>=3?.45:1);
      ctx.fillStyle=tone(a,.9);const size=Math.max(.5,dpr*(.45+dust.seed*.45));
      ctx.fillRect(p[0]-size/2,p[1]-size/2,size,size);
    }
    const root=point(0,0,0),radius=Math.min(h*.17,90*dpr);
    const glow=ctx.createRadialGradient(root[0],root[1],0,root[0],root[1],radius);
    glow.addColorStop(0,tone(.78*shape.light,1));glow.addColorStop(.12,tone(.25*shape.light,.95));
    glow.addColorStop(.43,tone(.08*shape.light,.55));glow.addColorStop(1,tone(0));
    ctx.fillStyle=glow;ctx.fillRect(root[0]-radius,root[1]-radius,radius*2,radius*2);
    ctx.globalCompositeOperation='source-over';
  }
  dispose():void{this.#ctx.clearRect(0,0,this.#ctx.canvas.width,this.#ctx.canvas.height);this.#dust=[];}
}
