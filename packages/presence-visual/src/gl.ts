import {budget,type PresenceLayout,type ResolvedQuality,type ShapeState} from './geometry.ts';
import {vertexSource,fragmentSource} from './shaders.ts';
export interface DrawMetrics {meshVertices:number;filamentVertices:number;particles:number;drawCalls:number;bufferBytes:number;raySteps:number;interiorSamples:number}
export interface Engine {
  kind:'webgl2'|'canvas2d';
  draw(time:number,phase:number,shape:ShapeState,dpr:number):void;
  counts():DrawMetrics;
  dispose():void;
}
function shader(gl:WebGL2RenderingContext,type:number,source:string):WebGLShader{
  const out=gl.createShader(type);if(!out)throw Error('Shader allocation failed');
  gl.shaderSource(out,source);gl.compileShader(out);
  if(!gl.getShaderParameter(out,gl.COMPILE_STATUS)){
    const log=gl.getShaderInfoLog(out);gl.deleteShader(out);throw Error('Presence shader compile: '+log);
  }
  return out;
}
function program(gl:WebGL2RenderingContext):WebGLProgram{
  const v=shader(gl,gl.VERTEX_SHADER,vertexSource),f=shader(gl,gl.FRAGMENT_SHADER,fragmentSource);
  const p=gl.createProgram();
  if(!p){gl.deleteShader(v);gl.deleteShader(f);throw Error('Program allocation failed');}
  gl.attachShader(p,v);gl.attachShader(p,f);gl.linkProgram(p);gl.deleteShader(v);gl.deleteShader(f);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)){
    const log=gl.getProgramInfoLog(p);gl.deleteProgram(p);throw Error('Presence program link: '+log);
  }
  return p;
}
export class GLEngine implements Engine {
  readonly kind='webgl2';
  #gl:WebGL2RenderingContext;
  #program:WebGLProgram;
  #vao:WebGLVertexArrayObject;
  #uniforms:Record<string,WebGLUniformLocation|null>={};
  #layout:PresenceLayout;
  #counts:DrawMetrics;
  constructor(gl:WebGL2RenderingContext,quality:ResolvedQuality,layout:PresenceLayout){
    this.#gl=gl;this.#layout=layout;this.#program=program(gl);
    const caps=budget(quality,layout);
    this.#counts={meshVertices:0,filamentVertices:0,particles:caps.sparks,drawCalls:1,bufferBytes:0,raySteps:caps.steps,interiorSamples:caps.interiorSamples};
    const vao=gl.createVertexArray();if(!vao){gl.deleteProgram(this.#program);throw Error('VAO allocation failed');}
    this.#vao=vao;
    for(const u of ['u_size','u_time','u_phase','u_shape','u_tone','u_budget'])this.#uniforms[u]=gl.getUniformLocation(this.#program,u);
    gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.disable(gl.BLEND);gl.clearColor(0,0,0,0);
  }
  draw(time:number,phase:number,shape:ShapeState,_dpr:number):void{
    const g=this.#gl,u=this.#uniforms;
    g.viewport(0,0,g.drawingBufferWidth,g.drawingBufferHeight);g.clear(g.COLOR_BUFFER_BIT);
    g.useProgram(this.#program);g.bindVertexArray(this.#vao);
    g.uniform2f(u.u_size??null,g.drawingBufferWidth,g.drawingBufferHeight);
    g.uniform1f(u.u_time??null,time);g.uniform1f(u.u_phase??null,phase);
    g.uniform4f(u.u_shape??null,shape.motion,shape.light,shape.warmth,shape.level);
    g.uniform4f(u.u_tone??null,shape.hue,shape.chroma,shape.attention,this.#layout==='compact'?1:0);
    g.uniform3i(u.u_budget??null,this.#counts.raySteps,this.#counts.interiorSamples,this.#counts.particles);
    g.drawArrays(g.TRIANGLES,0,3);g.bindVertexArray(null);
  }
  counts():DrawMetrics{return {...this.#counts};}
  dispose():void{this.#gl.deleteVertexArray(this.#vao);this.#gl.deleteProgram(this.#program);if(!this.#gl.isContextLost())this.#gl.getExtension("WEBGL_lose_context")?.loseContext();}
}
