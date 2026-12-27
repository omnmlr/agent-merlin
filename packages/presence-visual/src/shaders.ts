import {KNOTS,TWIST,WIDTH} from './geometry.ts';
const glFloat=(value:number)=>Number.isInteger(value)?value.toFixed(1):String(value);
const knots=KNOTS.flat().map(p=>'vec3('+p.map(glFloat).join(',')+')').join(',\n');
const widths=WIDTH.map(glFloat).join(',');
const twists=TWIST.map(glFloat).join(',');
/** Shared original parametric deformation. Everything is evaluated on GPU. */
export const vertexSource=`#version 300 es
precision highp float;
layout(location=0) in vec4 a_arc;
layout(location=1) in float a_seed;
uniform vec2 u_size;
uniform float u_dpr;
uniform float u_time;
uniform float u_phase;
uniform vec4 u_shape; // spread,lift,motion,light
uniform vec2 u_tone; // warmth, actual listening level
uniform float u_compact;
out vec4 v_arc;
out vec3 v_position;
out vec3 v_normal;
out float v_seed;
out float v_taper;
const float PI=3.14159265359;
const vec3 ROOT=vec3(0.0,-.73,.08);
const vec3 K[40]=vec3[40](
${knots});
const float WIDTH[5]=float[5](${widths});
const float TWIST[5]=float[5](${twists});
vec3 safeNorm(vec3 v){return v/max(1e-7,length(v));}
vec3 centerline(int b,float s){
  float q=clamp(s,0.0,1.0)*7.0;
  int i=min(6,int(floor(q)));float t=q-float(i),t2=t*t,t3=t2*t;
  int offset=8*b;
  vec3 a=K[offset+max(0,i-1)],c=K[offset+i+1],d=K[offset+min(7,i+2)],bb=K[offset+i];
  return .5*(2.0*bb+(-a+c)*t+(2.0*a-5.0*bb+4.0*c-d)*t2+(-a+3.0*bb-3.0*c+d)*t3);
}
vec3 surfacePoint(int b,float s,float u){
  s=clamp(s,0.0,1.0);vec3 k=centerline(b,s);
  vec3 tangent=safeNorm(centerline(b,s+.003)-centerline(b,s-.003));
  vec3 side=safeNorm(cross(tangent,vec3(0,0,1))),bin=safeNorm(cross(tangent,side));
  float bF=float(b);
  float env=pow(max(0.0,sin(PI*s)),b<3?.70:.43);
  float tw=TWIST[b]+sin(s*6.2831853+bF*.7)*.64+u_shape.z*sin(u_time*.57+s*3.2+bF)*.14;
  vec3 span=side*cos(tw)+bin*sin(tw),bow=-side*sin(tw)+bin*cos(tw);
  float w=WIDTH[b]*env*(b<3?1.0+.12*sin(s*8.6+bF):1.0);
  vec3 p=k+span*u*w+bow*(u*u-.51)*w*.45;
  float deform=env*u_shape.z*(b<3?1.0:.55);
  p+=vec3(sin(s*7.2+u_time*.68+bF*1.2)*.035,sin(s*5.8-u_time*.54+bF*.9)*.037,cos(s*6.3+u_time*.7+bF)*.08)*deform;
  p.x*=u_shape.x;p.y=(p.y-ROOT.y)*(u_shape.y+u_tone.y*.065)+ROOT.y;
  return p;
}
vec2 project(vec3 p){
  float aspect=u_size.x/max(1.0,u_size.y);
  float zoom=mix(.82,min(.86,aspect*.86),u_compact);
  float depth=1.0/(1.0-.13*p.z);
  return vec2(p.x*zoom*depth/aspect,p.y*zoom*depth-.04);
}
void main(){
  float s=a_arc.x,u=a_arc.y,kind=a_arc.w;
  int b=int(a_arc.z+.1);
  vec3 p=ROOT,n=vec3(0,0,1);
  float fade=1.0;
  if(kind<3.5){
    if(kind>2.5){
      // Particles flow along actual folded surfaces; not a world-space sphere.
      s=fract(a_arc.x+u_phase*(.48+a_seed*.8));
      u+=sin(u_time*.43+a_seed*53.0+s*5.0)*.035;
      p=surfacePoint(b,s,u);
      p.z+=sin(a_seed*97.0+s*12.0)*.045;
      p.y+=sin(a_seed*57.0+s*9.0)*.012;
      fade=smoothstep(.015,.09,s)*(1.0-smoothstep(.88,1.0,s));
    }else{
      p=surfacePoint(b,s,u);
      if(kind<.5){
        n=safeNorm(cross(surfacePoint(b,s+.002,u)-surfacePoint(b,s-.002,u),surfacePoint(b,s,u+.003)-surfacePoint(b,s,u-.003)));
      }
      fade=(.50+.50*smoothstep(.0,.04,s))*(b<3?1.0:1.0-smoothstep(.78,1.0,s));
    }
  }
  v_position=p;v_normal=n;v_arc=vec4(s,u,float(b),kind);v_seed=a_seed;v_taper=fade;
  gl_Position=vec4(project(p),0.0,1.0);
  float sparkle=.55+pow(a_seed,6.0)*1.75;
  gl_PointSize=kind<3.5 ? max(1.0,sparkle*u_dpr*(u_compact>.5?.88:1.1))
    : kind<4.5? min(270.0,max(8.0,u_size.y*.34))
    : kind<5.5? min(120.0,max(6.0,u_size.y*.125))
    : min(90.0,max(4.0,u_size.y*.070));
}`;

export const fragmentSource=`#version 300 es
precision highp float;
uniform float u_time;
uniform float u_phase;
uniform vec4 u_shape;
uniform vec2 u_tone;
uniform float u_compact;
in vec4 v_arc;
in vec3 v_position;
in vec3 v_normal;
in float v_seed;
in float v_taper;
out vec4 outColor;
const float PI=3.14159265;
vec3 silver(float luminosity){
  vec3 cool=mix(vec3(.40,.49,.73),vec3(.91,.95,1.0),clamp(luminosity,0.0,1.0));
  vec3 warm=mix(vec3(.69,.49,.28),vec3(1.0,.94,.80),clamp(luminosity,0.0,1.0));
  return mix(cool,warm,u_tone.x*.68);
}
void main(){
  float s=v_arc.x,u=v_arc.y,b=v_arc.z,kind=v_arc.w;
  float alpha=0.0;vec3 color=vec3(.9,.94,1.0);
  float rootFade=smoothstep(.0,.024,s);
  if(kind<.5){
    // Two-sided thin folded surface: edge transmission and narrow moving
    // specular highlight, with no texture maps or normal impostor.
    vec3 n=normalize(v_normal+vec3(0.0,0.0,1e-6));
    vec3 v=normalize(vec3(0.0,0.0,3.0)-v_position);
    float facing=abs(dot(n,v));float fres=pow(1.0-facing,2.3);
    vec3 k=normalize(vec3(-.42,.61,1.0)),k2=normalize(vec3(.65,.30,.65));
    float spec=pow(abs(dot(n,normalize(k+v))),21.0);
    float rim2=pow(abs(dot(n,normalize(k2+v))),35.0);
    float edge=pow(abs(u),9.0);
    float caustic=exp(-pow((u-(.48*sin(s*5.5+b*.8+.35)))/.16,2.0))*(.30+.70*sin(s*PI));
    float ridge=pow(max(0.0,cos((u+.7*sin(s*4.8+b))*16.0)),12.0)*.018;
    float sweep=.65+.35*sin(s*12.0-u_phase*6.283+b*1.3);
    alpha=(.010+.090*fres+.115*spec+.045*rim2+.068*edge+.050*caustic*sweep+ridge);
    alpha*=v_taper*(b>=3.0?.30:1.0)*u_shape.w;
    color=silver(.32+fres*.42+spec*.55+edge*.18);
    if(u_compact>.5){alpha*=1.50;color=silver(.64+spec*.70);}
  }else if(kind<2.5){
    // Fine coherent filaments with separate edge threads and slow travelling
    // light along every curve.
    float wave=pow(max(0.0,cos(s*15.0-u_phase*9.0+v_seed*2.8+b*1.2)),8.0);
    float glint=pow(max(0.0,sin(s*12.4+v_seed*7.0+b*.8+u_time*.26)),18.0);
    float crest=.52+.48*sin(s*PI);
    float edge=kind>1.5?1.0:0.0;
    float airy=b>=3.0?.43:1.0;
    alpha=(.025+.045*wave+.035*glint)*crest*(1.0+.35*v_seed);
    alpha+=edge*(.14+.15*wave+.09*glint);
    alpha*=u_shape.w*airy*v_taper*(.18+.82*rootFade);
    if(u_compact>.5){alpha*=edge>.5?1.55:.70;}
    color=silver(.42+wave*.55+edge*.4);
  }else if(kind<3.5){
    vec2 p=gl_PointCoord*2.0-1.0;
    float r=dot(p,p);
    float dotShape=exp(-r*3.7)*(1.0-smoothstep(.44,1.0,r));
    float sparkle=.35+.65*pow(.5+.5*sin(v_seed*73.0+u_time*.55+s*4.0),4.0);
    float brightness=.45+.55*pow(v_seed,3.0);
    alpha=dotShape*brightness*sparkle*v_taper*u_shape.w*(b>=3.0?.52:1.0);
    color=silver(.76+v_seed*.3);
  }else{
    // The light knot is a tiny emitting seam, not a sphere. Three soft
    // point primitives produce airy diffusion, focused core and diffraction.
    vec2 p=gl_PointCoord*2.0-1.0;float r=dot(p,p);
    if(kind<4.5){
      alpha=exp(-r*7.0)*.105*(1.0-smoothstep(.65,1.0,r));color=silver(.35);
    }else if(kind<5.5){
      alpha=exp(-r*9.0)*.34*(1.0-smoothstep(.55,1.0,r));color=silver(.8);
    }else{
      float pin=exp(-r*16.0);
      float horizontal=exp(-abs(p.y)*46.0-abs(p.x)*5.0)*.62;
      float vertical=exp(-abs(p.x)*50.0-abs(p.y)*8.0)*.33;
      alpha=(pin+horizontal+vertical)*.88*(1.0-smoothstep(.7,1.0,r));
      color=silver(1.0);
    }
    alpha*=u_shape.w;
  }
  alpha=clamp(alpha,0.0,1.0);
  // Premultiplied light; transparent outside the moving sculpture.
  outColor=vec4(color*alpha,alpha);
}`;
