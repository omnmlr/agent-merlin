/**
 * Lumen: an original open, asymmetrical family of folded silk surfaces.
 * Each path starts at a low light knot and curls back through a separate
 * depth layer. The lateral paths are thin, receding wisps, not a sphere.
 */
export type Vec3 = readonly [number,number,number];
export type PresenceState='idle'|'listening'|'working'|'approval';
export type PresenceLayout='hero'|'compact';
export type PresenceQuality='auto'|'high'|'low'|'static';
export type ResolvedQuality=Exclude<PresenceQuality,'auto'>;
export interface ShapeState {spread:number;lift:number;motion:number;flow:number;light:number;warmth:number;level:number}
export const STATE:Readonly<Record<PresenceState,ShapeState>>=Object.freeze({
  idle:Object.freeze({spread:.94,lift:.94,motion:.48,flow:.045,light:.69,warmth:.00,level:0}),
  listening:Object.freeze({spread:.99,lift:1.08,motion:.75,flow:.075,light:.88,warmth:.05,level:0}),
  working:Object.freeze({spread:1.12,lift:1.06,motion:1.0,flow:.145,light:1.0,warmth:.00,level:0}),
  approval:Object.freeze({spread:.92,lift:1.02,motion:.25,flow:.020,light:.83,warmth:.85,level:0}),
});
export const STATE_NAMES=Object.freeze(['idle','listening','working','approval'] as const);
export const ROOT:Vec3=Object.freeze([0,-.73,.08]);
/** Distinct arcs, depth and twist; no circular or spherical base model. */
export const KNOTS:readonly (readonly Vec3[])[]=Object.freeze([
  Object.freeze([ROOT,[-.40,-.36,.27],[-.62,.25,.27],[-.27,.83,.03],[.39,.71,-.11],[.73,.21,-.18],[.28,-.39,-.12],[.045,-.70,.08]] as const),
  Object.freeze([ROOT,[.33,-.46,.33],[.89,-.08,.37],[.70,.42,.30],[.22,.57,.12],[-.21,.18,.15],[-.06,-.39,.18],[.025,-.69,.08]] as const),
  Object.freeze([ROOT,[.04,-.26,-.32],[.24,.29,-.43],[.63,1.01,-.37],[.92,.78,-.27],[.80,.27,-.28],[.24,-.42,-.31],[.025,-.70,.07]] as const),
  Object.freeze([ROOT,[-.46,-.62,.03],[-.97,-.43,-.02],[-1.54,-.35,-.12],[-2.15,-.49,-.26],[-2.74,-.66,-.34],[-3.25,-.58,-.38],[-3.70,-.64,-.38]] as const),
  Object.freeze([ROOT,[.47,-.57,.18],[.98,-.50,.07],[1.54,-.28,-.02],[2.16,-.10,-.14],[2.78,-.24,-.28],[3.26,-.46,-.31],[3.72,-.43,-.43]] as const),
]);
export const WIDTH=Object.freeze([.49,.39,.28,.15,.18]);
export const TWIST=Object.freeze([.54,-.44,1.10,-.15,.70]);
const TAU=2*Math.PI;
export const clamp=(x:number,min:number,max:number)=>Math.min(max,Math.max(min,x));
export const saturate=(x:number)=>clamp(x,0,1);
export const mix=(a:number,b:number,t:number)=>a+(b-a)*t;
const add=(a:Vec3,b:Vec3):Vec3=>[a[0]+b[0],a[1]+b[1],a[2]+b[2]];
const scale=(a:Vec3,k:number):Vec3=>[a[0]*k,a[1]*k,a[2]*k];
const sub=(a:Vec3,b:Vec3):Vec3=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const norm=(a:Vec3):Vec3=>scale(a,1/Math.max(1e-8,Math.hypot(...a)));
const cross=(a:Vec3,b:Vec3):Vec3=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
export function centerline(branch:number,s:number):Vec3{
  const knots=KNOTS[branch];if(!knots)throw Error('Unknown branch');
  const q=saturate(s)*7,i=Math.min(6,Math.floor(q)),t=q-i,t2=t*t,t3=t2*t;
  const a=knots[Math.max(0,i-1)]!,b=knots[i]!,c=knots[i+1]!,d=knots[Math.min(7,i+2)]!;
  return [0,1,2].map(axis=>.5*((2*b[axis]!)+(-a[axis]!+c[axis]!)*t+(2*a[axis]!-5*b[axis]!+4*c[axis]!-d[axis]!)*t2+(-a[axis]!+3*b[axis]!-3*c[axis]!+d[axis]!)*t3)) as unknown as Vec3;
}
export function surfacePoint(branch:number,s:number,u:number,time:number,state:ShapeState):Vec3{
  s=saturate(s);const k=centerline(branch,s);
  const tangent=norm(sub(centerline(branch,s+.003),centerline(branch,s-.003)));
  const side=norm(cross(tangent,[0,0,1])),bin=norm(cross(tangent,side));
  const env=Math.pow(Math.max(0,Math.sin(Math.PI*s)),branch<3?.70:.43);
  const twist=TWIST[branch]!+Math.sin(s*TAU+branch*.7)*.64+state.motion*Math.sin(time*.57+s*3.2+branch)*.14;
  const span=add(scale(side,Math.cos(twist)),scale(bin,Math.sin(twist)));
  const bow=add(scale(side,-Math.sin(twist)),scale(bin,Math.cos(twist)));
  const w=WIDTH[branch]!*env*(branch<3?1+.12*Math.sin(s*8.6+branch):1);
  let p=add(k,add(scale(span,u*w),scale(bow,(u*u-.51)*w*.45)));
  const deform=env*state.motion*(branch<3?1:.55);
  p=add(p,[Math.sin(s*7.2+time*.68+branch*1.2)*.035*deform,Math.sin(s*5.8-time*.54+branch*.9)*.037*deform,Math.cos(s*6.3+time*.7+branch)*.08*deform]);
  const height=state.lift+state.level*.065;
  return [p[0]*state.spread,(p[1]-ROOT[1])*height+ROOT[1],p[2]];
}
export function projectPoint(p:Vec3,width:number,height:number,layout:PresenceLayout):readonly [number,number,number] {
  const aspect=width/Math.max(1,height);
  const zoom=layout==='hero'? .82 : Math.min(.86,aspect*.86);
  const depth=1/(1-.13*p[2]);
  return [(p[0]*zoom*depth/aspect*.5+.5)*width,(-p[1]*zoom*depth*.5+.52)*height,depth];
}
export function stateFor(state:PresenceState,level=0):ShapeState{
  if(!STATE_NAMES.includes(state))throw Error('Invalid presence state');
  return {...STATE[state],level:state==='listening'?saturate(Number.isFinite(level)?level:0):0};
}
export function interpolateState(previous:ShapeState,target:ShapeState,dt:number):ShapeState{
  const amount=1-Math.exp(-Math.max(0,Math.min(.1,dt))*4.6);
  return {spread:mix(previous.spread,target.spread,amount),lift:mix(previous.lift,target.lift,amount),motion:mix(previous.motion,target.motion,amount),flow:mix(previous.flow,target.flow,amount),light:mix(previous.light,target.light,amount),warmth:mix(previous.warmth,target.warmth,amount),level:mix(previous.level,target.level,amount)};
}
export function random(seed:number):()=>number{
  let x=seed>>>0;return ()=>{x=(Math.imul(x,1664525)+1013904223)>>>0;return x/4294967296;};
}
export interface GeometryBudget {branches:number;length:number;across:number;strands:number;particles:number}
export function budget(quality:ResolvedQuality,layout:PresenceLayout):GeometryBudget{
  const branches=layout==='hero'?5:3;
  if(layout==='compact')return quality==='high'?{branches,length:64,across:10,strands:22,particles:280}:{branches,length:48,across:6,strands:13,particles:140};
  return quality==='high'?{branches,length:104,across:12,strands:39,particles:2800}
    : quality==='low'?{branches,length:64,across:7,strands:20,particles:850}
    : {branches,length:70,across:8,strands:23,particles:1000};
}
export interface Geometry {
  mesh:Float32Array;filaments:Float32Array;particles:Float32Array;glow:Float32Array;
  budget:GeometryBudget;
}
/** Static parametric attributes packed as [s,u,branch,kind,seed]. */
export function createGeometry(quality:ResolvedQuality,layout:PresenceLayout):Geometry{
  const config=budget(quality,layout),mesh:number[]=[],filaments:number[]=[],particles:number[]=[];
  const put=(a:number[],s:number,u:number,b:number,k=0,seed=0)=>a.push(s,u,b,k,seed);
  const rng=random(0x53b43d21);
  for(let b=config.branches-1;b>=0;b--){
    for(let i=0;i<config.length;i++){
      const s=i/config.length,t=(i+1)/config.length;
      for(let j=0;j<config.across;j++){
        const u=j/config.across*2-1,v=(j+1)/config.across*2-1;
        put(mesh,s,u,b);put(mesh,t,u,b);put(mesh,t,v,b);put(mesh,s,u,b);put(mesh,t,v,b);put(mesh,s,v,b);
      }
    }
    for(let j=0;j<config.strands;j++){
      const u=j/(config.strands-1)*2-1,seed=rng();
      const kind=(j===0||j===config.strands-1)?2:1;
      for(let i=0;i<config.length;i++){
        put(filaments,i/config.length,u,b,kind,seed);
        put(filaments,(i+1)/config.length,u,b,kind,seed);
      }
    }
  }
  // Dust is distributed along the surfaces, with slight off-surface drift.
  for(let i=0;i<config.particles;i++){
    const b=Math.floor(rng()*config.branches);
    const s=rng(),u=(rng()*2-1)*(rng()<.15?1.55:1.04);
    put(particles,s,u,b,3,rng());
  }
  const glow=new Float32Array([0,0,5,4,0,0,0,5,5,.5,0,0,5,6,1]);
  return {mesh:new Float32Array(mesh),filaments:new Float32Array(filaments),particles:new Float32Array(particles),glow,budget:config};
}
