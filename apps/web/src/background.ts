/** Pure, deterministic parameters for the two experimental black dot fields. */
export type BackgroundVariant = 'field' | 'drift';

export const DOT_RADIUS = 0.92;
export const DOT_BASE_ALPHA = 0.30;
export const DOT_GREY = 200;

export function backgroundVariant(search: string): BackgroundVariant {
  return new URLSearchParams(search).get('background') === 'drift' ? 'drift' : 'field';
}

export function gridSpacing(width: number): number { return width < 600 ? 24 : 27; }
export function pixelRatio(devicePixelRatio: number): number {
  return Math.max(1, Math.min(2, Number.isFinite(devicePixelRatio) ? devicePixelRatio : 1));
}
export function smoothFalloff(distance: number, radius: number): number {
  const n = Math.max(0, 1 - distance / radius);
  return n * n * (3 - 2 * n);
}
export interface DotState {
  variant: BackgroundVariant;
  width:number; height:number; t:number;
  pointer?: {x:number;y:number;strength:number};
  pulse?: {x:number;y:number;age:number};
  reducedMotion?:boolean;
}

/** Only dot opacity changes; no coloured glow or gradients are painted. */
export function dotOpacity(x:number,y:number,state:DotState):number {
  if(state.reducedMotion) return DOT_BASE_ALPHA;
  const {variant,width,height,t,pointer,pulse}=state;
  let a = DOT_BASE_ALPHA;
  if(variant === 'field') {
    // A slow, almost imperceptible idle breath concentrated on a small patch.
    const idleX=width*(0.50 + 0.18*Math.sin(t/7.2));
    const idleY=height*(0.46 + 0.15*Math.sin(t/9.3+1));
    a+=0.028*smoothFalloff(Math.hypot(x-idleX,y-idleY),220);
    if(pointer) {
      a += 0.21 * Math.max(0,Math.min(1,pointer.strength)) *
        smoothFalloff(Math.hypot(x-pointer.x,y-pointer.y),168);
    }
  } else {
    // A softly wandering band of near-neutral brightness. The positions of
    // the dots stay perfectly regular. This alternative has no parallax.
    const currentX=width*(0.5+0.32*Math.sin(t/5.8));
    const currentY=height*(0.48+0.26*Math.sin(t/8.6+0.8));
    const d=Math.hypot((x-currentX)*0.78,y-currentY);
    const patch=smoothFalloff(d,Math.min(280,Math.max(160,width*0.28)));
    const wave=0.5+0.5*Math.sin(x*0.034+y*0.025-t*0.78);
    a+=patch*(0.05+0.09*wave);
  }
  // An actual pointer press or Core action sends a short, bounded ring
  // through nearby dots; it never changes the black space between them.
  if(pulse && pulse.age >= 0 && pulse.age < 1050) {
    const r=pulse.age*0.19;
    const ring=Math.max(0,1-Math.abs(Math.hypot(x-pulse.x,y-pulse.y)-r)/24);
    a+=0.13*ring*(1-pulse.age/1050);
  }
  return Math.min(0.49,Math.max(DOT_BASE_ALPHA,a));
}

/** A bounded, time-decaying record of actual input, never a simulated task. */
export type BrushPoint={x:number;y:number;time:number;speed:number;angle:number;hue:number;linked:boolean};
export const BRUSH_LIFE_MS=1200;
export const BRUSH_MAX_POINTS=72;
export function brushOpacity(age:number){if(!Number.isFinite(age)||age<0||age>=BRUSH_LIFE_MS)return 0;return Math.pow(1-age/BRUSH_LIFE_MS,1.75);}
/** Resample motion by travelled distance; don't bridge disconnected gestures. */
export function brushMotion(previous:BrushPoint|undefined,x:number,y:number,time:number):BrushPoint[]{
  if(![x,y,time].every(Number.isFinite))return [];
  if(!previous||time-previous.time>210||time<previous.time||Math.hypot(x-previous.x,y-previous.y)>260)return [{x,y,time,speed:0,angle:0,hue:0,linked:false}];
  const dx=x-previous.x,dy=y-previous.y,distance=Math.hypot(dx,dy);
  if(distance<5)return [];
  const count=Math.min(28,Math.ceil(distance/8)),angle=Math.atan2(dy,dx),speed=Math.min(2.3,distance/Math.max(1,time-previous.time));
  return Array.from({length:count},(_,index)=>{const fraction=(index+1)/count;return {x:previous.x+dx*fraction,y:previous.y+dy*fraction,time:previous.time+(time-previous.time)*fraction,speed,angle,hue:previous.hue+distance*fraction*.23,linked:true};});
}
