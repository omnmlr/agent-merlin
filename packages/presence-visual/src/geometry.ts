/** Authoritative host states, never inferred from animation time. */
export type PresenceState='idle'|'listening'|'working'|'approval';
export type PresenceLayout='hero'|'compact';
export type PresenceQuality='auto'|'high'|'low'|'static';
export type ResolvedQuality=Exclude<PresenceQuality,'auto'>;
export interface ShapeState {
  spread:number;lift:number;motion:number;flow:number;light:number;warmth:number;level:number;
  hue:number;chroma:number;attention:number;
}
export const STATE:Readonly<Record<PresenceState,ShapeState>>=Object.freeze({
  idle:Object.freeze({spread:.98,lift:.98,motion:.33,flow:.04,light:.73,warmth:0,level:0,hue:.73,chroma:.35,attention:.55}),
  listening:Object.freeze({spread:1.0,lift:1.02,motion:.58,flow:.095,light:.92,warmth:.02,level:0,hue:.48,chroma:.76,attention:1}),
  working:Object.freeze({spread:1.0,lift:1.0,motion:1,flow:.16,light:1.08,warmth:0,level:0,hue:.68,chroma:1,attention:.88}),
  approval:Object.freeze({spread:.98,lift:1.0,motion:.17,flow:.018,light:.90,warmth:.84,level:0,hue:.11,chroma:.4,attention:.72}),
});
export const STATE_NAMES=Object.freeze(['idle','listening','working','approval'] as const);
export const clamp=(x:number,min:number,max:number)=>Math.min(max,Math.max(min,x));
export const saturate=(x:number)=>clamp(x,0,1);
export const mix=(a:number,b:number,t:number)=>a+(b-a)*t;
export function stateFor(state:PresenceState,level=0):ShapeState{
  if(!STATE_NAMES.includes(state))throw Error('Invalid presence state');
  return {...STATE[state],level:state==='listening'?saturate(Number.isFinite(level)?level:0):0};
}
export function interpolateState(previous:ShapeState,target:ShapeState,dt:number):ShapeState{
  const amount=1-Math.exp(-Math.max(0,Math.min(.1,dt))*4.6);
  return {spread:mix(previous.spread,target.spread,amount),lift:mix(previous.lift,target.lift,amount),motion:mix(previous.motion,target.motion,amount),flow:mix(previous.flow,target.flow,amount),light:mix(previous.light,target.light,amount),warmth:mix(previous.warmth,target.warmth,amount),level:mix(previous.level,target.level,amount),
    hue:mix(previous.hue,target.hue,amount),chroma:mix(previous.chroma,target.chroma,amount),attention:mix(previous.attention,target.attention,amount)};
}
/** Raymarch budgets are fixed; no arbitrary model-generated shader inputs. */
export interface RayBudget {steps:number;interiorSamples:number;sparks:number}
export function budget(quality:ResolvedQuality,layout:PresenceLayout):RayBudget{
  if(layout==='compact')return quality==='high'?{steps:48,interiorSamples:6,sparks:7}:{steps:40,interiorSamples:5,sparks:5};
  return quality==='high'?{steps:64,interiorSamples:9,sparks:12}:{steps:45,interiorSamples:6,sparks:8};
}
