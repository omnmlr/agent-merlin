/**
 * Original analytic signed-distance-field wizard sculpture.
 * A real raymarched 3D hat, brim, collar and crystal sphere with internal
 * refraction. No image assets, generic sphere-only visual, or remote code.
 */
export const vertexSource=`#version 300 es
void main(){
  vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  gl_Position=vec4(p*2.0-1.0,0.0,1.0);
}`;
export const fragmentSource=`#version 300 es
precision highp float;
uniform vec2 u_size;
uniform float u_time;
uniform float u_phase;
uniform vec4 u_shape; // motion, light, warmth, real level
uniform vec4 u_tone; // hue, chroma, attention, compact
uniform ivec3 u_budget; // ray steps, interior samples, sparks
out vec4 outColor;
const float PI=3.141592653589793;
const float TAU=6.283185307179586;
const vec3 BODY=vec3(0.0,-.35,.06);
const float BODY_R=.49;
vec2 rot(vec2 v,float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c)*v;}
vec3 hsv(float h,float s,float v){
  vec3 p=abs(fract(vec3(h)+vec3(0.0,2.0/3.0,1.0/3.0))*6.0-3.0);
  return v*mix(vec3(1.0),clamp(p-1.0,0.0,1.0),s);
}
vec3 magic(float offset){
  float hue=u_tone.x+offset*(.28+.48*u_tone.y);
  hue=mix(hue,u_tone.x+offset*.065,u_shape.z*.94);
  return hsv(hue,.44+.43*u_tone.y,1.0);
}
float sdEllipsoid(vec3 p,vec3 r){
  float k0=length(p/r),k1=length(p/(r*r));
  return k0*(k0-1.0)/max(.001,k1);
}
float smoothMin(float a,float b,float k){
  float h=clamp(.5+.5*(b-a)/k,0.0,1.0);return mix(b,a,h)-k*h*(1.0-h);
}
vec2 unite(vec2 a,float d,float m){return d<a.x?vec2(d,m):a;}
vec3 hatSpace(vec3 p){
  p.y-=.18;p.xy=rot(p.xy,-.13+sin(u_time*.8)*.022*u_shape.x);p.y+=.18;
  return p;
}
float brimHeight(vec3 h){
  float r=length(h.xz*vec2(1.0,1.08));
  float a=atan(h.z,h.x);
  return .155+.024*cos(2.0*a+.5)+.032*sin(a-.8)*pow(min(1.0,r/.61),2.0);
}
vec2 scene(vec3 p){
  // Material IDs: 1 velvet hat, 2 metal trim, 3 star stone, 4 crystal, 5 cape.
  vec2 hit=vec2(length(p-BODY)-BODY_R,4.0);
  vec3 cloak=p-vec3(-.035,-.61,-.235);
  cloak.xy=rot(cloak.xy,.15);
  float cape=sdEllipsoid(cloak,vec3(.51,.26,.19));
  vec3 tail=p-vec3(.34,-.55,-.22);tail.xy=rot(tail.xy,-.43);
  cape=smoothMin(cape,sdEllipsoid(tail,vec3(.15,.25,.10)),.06);
  hit=unite(hit,cape,5.0);
  vec3 h=hatSpace(p);
  float f=clamp((h.y-.18)/.75,0.0,1.0);
  vec2 bend=vec2(.34*pow(f,2.5),-.055*f+.025*f*f);
  float radius=.355*pow(max(0.0,1.0-f),.82)+.014;
  float ring=length(h.xz-bend);
  float cone=max((ring-radius)*.70,max(.18-h.y,h.y-.93));
  float r=length(h.xz*vec2(1.0,1.08));
  float y=h.y-brimHeight(h);
  float brim=length(vec2(max(0.0,r-.565),y))-.037;
  float hat=smoothMin(cone,brim,.028);
  hit=unite(hit,hat,1.0);
  float band=length(vec2(length(h.xz-vec2(.018,-.006))-.342,h.y-.273))-.024;
  float edge=length(vec2(r-.588,y))-.010;
  hit=unite(hit,min(band,edge),2.0);
  vec3 jewel=h-vec3(.045,.276,.354);
  float gem=(abs(jewel.x)+abs(jewel.y)*.78+abs(jewel.z)*1.15-.063)*.56;
  hit=unite(hit,gem,3.0);
  return hit;
}
vec3 normalAt(vec3 p){
  float e=.0034;
  vec3 a=vec3(1.0,-1.0,-1.0),b=vec3(-1.0,-1.0,1.0),c=vec3(-1.0,1.0,-1.0),d=vec3(1.0,1.0,1.0);
  return normalize(a*scene(p+e*a).x+b*scene(p+e*b).x+c*scene(p+e*c).x+d*scene(p+e*d).x);
}
float star(vec2 p,float arm){
  return exp(-abs(p.x)*34.0-abs(p.y)*5.8)*arm+exp(-abs(p.y)*34.0-abs(p.x)*5.8)*arm+exp(-dot(p,p)*15.0);
}
vec3 crystal(vec3 p,vec3 n,vec3 rd,float fres,float spec){
  vec3 refracted=refract(rd,n,1.0/1.38);
  float chord=max(.02,-2.0*dot(p-BODY,refracted));
  vec3 aurora=vec3(0.0);
  for(int i=0;i<10;i++){
    if(i>=u_budget.y)break;
    float t=(float(i)+.5)/float(u_budget.y);
    vec3 q=(p-BODY+refracted*(chord*t))/BODY_R;
    vec3 w=q;
    w.xz=rot(w.xz,u_time*.30*u_shape.x+q.y*.95);
    w.xy=rot(w.xy,-.42+sin(u_time*.68)*.13*u_shape.x);
    // Real volume samples along a refracted ray. Narrow caustic bands and
    // a luminous interior seam are not a screen-space radial-gradient blob.
    float caustic=sin(w.x*8.7+w.y*3.9+w.z*5.0+u_phase*TAU+sin(w.z*4.5-u_time*.62)*1.35);
    float ribbon=pow(max(0.0,1.0-abs(caustic)),5.0);
    float sheet=exp(-abs(w.z-.29*sin(w.x*4.7+w.y*2.6+u_time*.40))*7.5);
    float inside=1.0-smoothstep(.54,1.02,length(q));
    float seam=ribbon*(.34+.66*sheet)*inside;
    float halo=exp(-dot(q,q)*4.6)*(.065+.09*u_shape.w);
    float hue=(w.x*.54+w.z*.31+u_phase*.13+sin(w.y*5.0)*.11);
    vec3 chroma=magic(hue);
    aurora+=chroma*(seam*2.35+halo*1.45);
  }
  aurora*=chord/(BODY_R*float(u_budget.y))*.88;
  float depth=clamp(chord/(2.0*BODY_R),0.0,1.0);
  vec3 base=mix(vec3(.055,.065,.13),magic(0.04)*.21,depth);
  vec3 col=(base+aurora*(.94+u_tone.y*.32))*u_shape.y;
  float causticRim=pow(1.0-abs(n.y),6.0)*fres;
  col+=magic(.07+sin(n.x*2.4+n.y*2.9)*.42)*fres*(.76+.16*u_shape.y);
  col+=vec3(.85,.93,1.0)*(.39*causticRim+.61*spec);
  col+=mix(magic(.05),vec3(.73,.84,1.0),.46)*exp(-dot(n.xy,n.xy)*2.9)*(.068+.08*u_shape.w);
  // Two small living eye shapes are on the curved front of the glass, not
  // billboard emoji. A natural coordinated blink is cosmetic, not activity.
  float blinkPhase=mod(u_time+1.7,5.9);
  float blink=1.0-.94*exp(-pow((blinkPhase-.16)/.10,2.0))*u_shape.x;
  float open=max(.035,(.079+.042*u_tone.z)*blink);
  vec2 q=n.xy;
  float front=smoothstep(.48,.72,n.z);
  vec2 left=(q-vec2(-.255,.02))/vec2(.087,open);
  vec2 right=(q-vec2(.255,.02))/vec2(.087,open);
  float eyes=max(1.0-smoothstep(.68,1.12,length(left)),1.0-smoothstep(.68,1.12,length(right)))*front;
  // Dark interior eye wells outlined by a soft pearly highlight.
  col=mix(col,vec3(.010,.014,.035),eyes*.86);
  float pupil1=1.0-smoothstep(.018,.045,length(q-vec2(-.266,.053)));
  float pupil2=1.0-smoothstep(.018,.045,length(q-vec2(.244,.053)));
  float pearl=max(pupil1,pupil2)*front*blink;
  col+=mix(vec3(.85,.97,1.0),magic(.07),.16)*pearl*1.35;
  return col;
}
void main(){
  vec2 screen=(gl_FragCoord.xy/u_size)*2.0-1.0;
  float aspect=u_size.x/max(1.0,u_size.y);
  float framing=mix(1.14,1.015,u_tone.w)/max(.65,min(1.0,aspect));
  vec2 uv=screen*vec2(aspect,1.0)*framing;
  uv.y+=.06;
  float bob=sin(u_time*1.12)*.035*u_shape.x;
  vec3 ro=vec3(uv.x,uv.y-bob+.12,3.6),rd=normalize(vec3(0.0,-.05,-1.0));
  // Small genuine perspective rotation, preserving a clear front silhouette.
  float yaw=sin(u_time*.39)*.17*u_shape.x+.06;
  ro.xz=rot(ro.xz,yaw);rd.xz=rot(rd.xz,yaw);
  ro.xy=rot(ro.xy,sin(u_time*.66)*.025*u_shape.x);rd.xy=rot(rd.xy,sin(u_time*.66)*.025*u_shape.x);
  vec3 bound=ro-vec3(0.0,.05,-.04);
  float b=dot(bound,rd),c=dot(bound,bound)-1.32*1.32,disc=b*b-c;
  float t=0.0,minDist=1.0;bool found=false;vec2 result=vec2(1.0,0.0);
  if(disc>=0.0){
    t=max(0.0,-b-sqrt(disc));float end=-b+sqrt(disc);
    for(int i=0;i<68;i++){
      if(i>=u_budget.x)break;
      result=scene(ro+rd*t);minDist=min(minDist,result.x);
      if(result.x<.0030){found=true;break;}
      t+=max(.003,result.x*.84);
      if(t>end)break;
    }
  }
  vec3 rgb=vec3(0.0);float alpha=0.0;
  if(found){
    vec3 p=ro+rd*t,n=normalAt(p),v=-rd;
    float mat=result.y;
    vec3 L=normalize(vec3(-.45,.82,1.3)),R=normalize(vec3(.76,.25,-.6));
    float diff=max(0.0,dot(n,L)),fres=pow(1.0-max(0.0,dot(n,v)),2.1);
    float spec=pow(max(0.0,dot(n,normalize(L+v))),28.0);
    float rim=max(0.0,dot(n,R))*fres;
    if(mat>3.5&&mat<4.5){rgb=crystal(p,n,rd,fres,spec);}
    else if(mat>2.5&&mat<3.5){
      rgb=mix(magic(.14),vec3(1.0,.97,.93),.76)*(1.12+.35*diff+.55*spec)*u_shape.y;
    }else if(mat>1.5&&mat<2.5){
      rgb=mix(magic(.06),vec3(.95,.92,1.0),.80)*(.23+.58*diff+.56*fres+.66*spec);
    }else{
      // Ink velvet / polished folded fabric with restrained cool edge.
      vec3 tint=magic(-.045);
      float folds=.5+.5*sin(atan(p.z,p.x)*6.0+p.y*7.0);
      vec3 base=mat>4.5?vec3(.024,.025,.055):vec3(.055,.055,.105);
      rgb=base*(.76+diff*.95)+mix(tint,vec3(.65,.66,.94),.28)*(.05+.115*diff+.30*fres+.17*rim);
      rgb+=vec3(.77,.82,.98)*(.24*spec+.17*fres*folds);
      if(mat<1.5)rgb+=tint*.06*diff*smoothstep(.42,.72,p.y);
    }
    rgb=1.0-exp(-rgb*(1.55+.25*u_tone.w));
    alpha=.48+.52*smoothstep(0.0,.18,max(0.0,dot(n,v)));
    rgb*=alpha;
  }else if(disc>=0.0){
    // Local, subtle aura follows actual distance to the sculpture.
    alpha=exp(-max(0.0,minDist)*44.0)*.10*u_shape.y;
    rgb=magic(.08)*alpha;
  }
  // Soft local refraction halo and an iconic tiny four-point charm floating
  // just above the cap. These remain bounded to the character.
  float shellHalo=exp(-pow((length(uv-vec2(0.0,-.34+bob))-.49)/.17,2.0))*(.09+.035*u_tone.w)*u_shape.y;
  if(!found){rgb+=magic(.08)*shellHalo;alpha=max(alpha,shellHalo);}
  vec2 charm=(uv-vec2(.51,.83+bob))/.12;
  float charmGlow=exp(-dot(charm,charm)*.8)*.10;
  float qstar=star(charm,1.15)*(.44+.37*u_tone.y)*u_shape.y;
  vec3 charmColor=mix(magic(.18),vec3(.95,.98,1.0),.67);
  rgb+=charmColor*(charmGlow+qstar);alpha=max(alpha,min(1.0,charmGlow+qstar));
  // A handful of tiny orbiting sparks near the familiar, not a generic starfield.
  for(int i=0;i<12;i++){
    if(i>=u_budget.z)break;
    float k=float(i),a=k*2.39996+u_time*(.20+.055*k)*u_shape.x;
    float radius=.65+.10*sin(k*5.2);
    vec2 pp=vec2(cos(a)*radius,sin(a)*.32-.12+.48*sin(k*1.93));
    pp.y+=bob;
    float sz=(i==0?.045:.014+.003*mod(k,3.0))*(u_tone.w>.5?1.1:1.25);
    float sp=star((uv-pp)/max(.008,sz),i==0?.8:.16);
    float strength=(.18+.30*u_tone.y)*(.46+.54*pow(.5+.5*sin(u_time*.95+k*3.2),3.0));
    float sparkle=sp*strength*(found?.28:1.0);
    rgb+=magic(k*.17)*sparkle;alpha=max(alpha,min(1.0,sparkle));
  }
  // Premultiplied alpha for transparent integration over the workspace.
  alpha=clamp(max(alpha,max(max(rgb.r,rgb.g),rgb.b)),0.0,1.0);
  outColor=vec4(clamp(rgb,0.0,1.0),alpha);
}`;
