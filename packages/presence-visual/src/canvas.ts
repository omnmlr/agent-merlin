import {budget,type PresenceLayout,type ResolvedQuality,type ShapeState} from './geometry.ts';
import type {DrawMetrics,Engine} from './gl.ts';
/** Deliberately cheaper fallback for browsers without WebGL2. Actual dynamic
 * original drawing, using the same silhouette and state color vocabulary. */
export class CanvasEngine implements Engine {
  readonly kind='canvas2d';
  #ctx:CanvasRenderingContext2D;
  #layout:PresenceLayout;
  #sparks:number;
  constructor(ctx:CanvasRenderingContext2D,quality:ResolvedQuality,layout:PresenceLayout){
    this.#ctx=ctx;this.#layout=layout;this.#sparks=budget(quality,layout).sparks;
  }
  counts():DrawMetrics{return {meshVertices:0,filamentVertices:0,particles:this.#sparks,drawCalls:0,bufferBytes:0,raySteps:0,interiorSamples:0};}
  draw(time:number,phase:number,shape:ShapeState,_dpr:number):void{
    const ctx=this.#ctx,w=ctx.canvas.width,h=ctx.canvas.height;
    const scale=Math.min(w,h)/(this.#layout==='compact'?2.04:2.25),light=shape.light,compact=this.#layout==='compact';
    const hue=shape.hue*360,shift=shape.chroma*85;
    const color=(offset=0,a=1,l=64)=>'hsla('+((hue+offset+360)%360)+','+(50+shape.chroma*38)+'%,'+l+'%,'+a+')';
    ctx.clearRect(0,0,w,h);ctx.save();
    ctx.translate(w/2,h/2+.025*scale+Math.sin(time*1.12)*.034*scale*shape.motion);ctx.scale(scale,scale);
    ctx.rotate(Math.sin(time*.66)*.025*shape.motion);
    // Faint aura around the glass crystal.
    let g=ctx.createRadialGradient(0,.34,.25,0,.34,.78);
    g.addColorStop(0,color(4,.20*light,57));g.addColorStop(.65,color(-25,.075*light,55));g.addColorStop(1,color(0,0));
    ctx.fillStyle=g;ctx.fillRect(-.83,-.43,1.66,1.55);
    // Back cape, shaped velvet folds.
    ctx.beginPath();ctx.moveTo(-.24,.08);ctx.bezierCurveTo(-.45,.12,-.60,.50,-.48,.76);
    ctx.bezierCurveTo(-.31,.87,-.13,.80,.01,.92);ctx.bezierCurveTo(.19,.84,.43,.91,.58,.70);
    ctx.bezierCurveTo(.53,.38,.39,.13,.28,.08);ctx.closePath();
    g=ctx.createLinearGradient(-.5,.2,.52,.85);g.addColorStop(0,color(-26,.80,22));g.addColorStop(.36,'#15152a');g.addColorStop(.72,'#080712');g.addColorStop(1,color(17,.62,28));
    ctx.fillStyle=g;ctx.fill();ctx.strokeStyle=color(0,.30,67);ctx.lineWidth=.012;ctx.stroke();
    // Refractive crystal body, clipped interior threads.
    ctx.save();ctx.beginPath();ctx.arc(0,.36,.455,0,Math.PI*2);ctx.clip();
    g=ctx.createRadialGradient(-.13,.16,.02,.03,.40,.52);
    g.addColorStop(0,'#c0e8ff');g.addColorStop(.14,color(-shift*.48,.95,76));g.addColorStop(.40,color(shift*.52,.90,52));
    g.addColorStop(.70,'#10142f');g.addColorStop(1,color(0,1,54));
    ctx.fillStyle=g;ctx.fillRect(-.5,-.10,1,1.05);
    ctx.globalCompositeOperation='screen';
    for(let i=0;i<(compact?4:7);i++){
      const k=i/(compact?4:7),y=.09+k*.51+Math.sin(time*.42+i*.84)*.04*shape.motion;
      ctx.beginPath();ctx.moveTo(-.49,y+.18);ctx.bezierCurveTo(-.19,y-.28,.02,y+.35,.49,y-.05);
      ctx.strokeStyle=color(Math.sin(k*6.3+phase*4)*shift,.34*light,61);ctx.lineWidth=.035+.009*(i%2);ctx.shadowColor=color(0,.4,55);ctx.shadowBlur=2*scale*.018;ctx.stroke();
    }
    ctx.shadowBlur=0;ctx.globalCompositeOperation='source-over';ctx.restore();
    // Surface glass reflection, crescent and pupils.
    ctx.beginPath();ctx.arc(0,.36,.453,0,Math.PI*2);ctx.strokeStyle=color(-14,.82,82);ctx.lineWidth=.018;ctx.stroke();
    ctx.beginPath();ctx.ellipse(-.17,.11,.12,.034,-.36,0,Math.PI*2);ctx.fillStyle='rgba(239,249,255,.60)';ctx.fill();
    for(const x of [-.115,.115]){
      ctx.beginPath();ctx.ellipse(x,.35,.034,.047*(.75+.25*shape.attention),0,0,Math.PI*2);ctx.fillStyle='#090c22';ctx.fill();
      ctx.beginPath();ctx.arc(x-.010,.334,.018,0,Math.PI*2);ctx.fillStyle='#f8fdff';ctx.fill();
    }
    // A distinctive pointed hat with curved tip and broad sculpted brim.
    ctx.save();ctx.translate(0,-.165);ctx.rotate(.13-Math.sin(time*.8)*.022*shape.motion);
    ctx.beginPath();ctx.ellipse(0,.015,.61,.095,-.035,0,Math.PI*2);
    g=ctx.createLinearGradient(-.61,0,.61,.12);
    g.addColorStop(0,color(7,.85,54));g.addColorStop(.14,'#292943');g.addColorStop(.5,'#111223');g.addColorStop(.75,'#25233e');g.addColorStop(1,color(-8,.8,42));
    ctx.fillStyle=g;ctx.fill();ctx.strokeStyle=color(0,.72,66);ctx.lineWidth=.012;ctx.stroke();
    ctx.beginPath();ctx.moveTo(-.355,-.018);ctx.bezierCurveTo(-.27,-.32,-.15,-.60,.01,-.72);
    ctx.bezierCurveTo(.10,-.81,.22,-.81,.30,-.84);ctx.bezierCurveTo(.24,-.67,.23,-.54,.28,-.35);
    ctx.bezierCurveTo(.29,-.21,.34,-.08,.36,-.02);ctx.closePath();
    g=ctx.createLinearGradient(-.38,-.70,.38,-.12);g.addColorStop(0,color(0,.9,46));g.addColorStop(.31,'#24263b');g.addColorStop(.57,'#111124');g.addColorStop(1,color(-20,.85,22));
    ctx.fillStyle=g;ctx.fill();ctx.strokeStyle=color(0,.49,70);ctx.lineWidth=.011;ctx.stroke();
    ctx.beginPath();ctx.ellipse(0,-.075,.335,.032,-.035,0,Math.PI*2);
    ctx.strokeStyle=color(4,.85,76);ctx.lineWidth=.024;ctx.stroke();
    ctx.beginPath();ctx.moveTo(.035,-.15);ctx.lineTo(.095,-.08);ctx.lineTo(.035,-.022);ctx.lineTo(-.021,-.08);ctx.closePath();
    ctx.fillStyle=color(shift*.12,.98,86);ctx.fill();
    ctx.restore();
    ctx.save();ctx.translate(.51,-.83);ctx.fillStyle=color(30,.89,83);
    ctx.beginPath();ctx.moveTo(0,-.048);ctx.quadraticCurveTo(.009,-.010,.046,0);ctx.quadraticCurveTo(.010,.009,0,.048);ctx.quadraticCurveTo(-.009,.010,-.046,0);ctx.quadraticCurveTo(-.009,-.010,0,-.048);ctx.fill();ctx.restore();
    for(let i=0;i<this.#sparks;i++){
      const a=i*2.39996+time*.2*shape.motion,r=.66+.07*Math.sin(i*5.2),x=Math.cos(a)*r,y=Math.sin(a)*.32+.14-.40*Math.sin(i*1.93);
      ctx.fillStyle=color(i*17,.29+.19*shape.chroma,83);
      const s=i===0?.018:.010;ctx.beginPath();ctx.arc(x,y,s,0,Math.PI*2);ctx.fill();
    }
    ctx.restore();
  }
  dispose():void{this.#ctx.clearRect(0,0,this.#ctx.canvas.width,this.#ctx.canvas.height);}
}
