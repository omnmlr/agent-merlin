import {createGeometry,type PresenceLayout,type ResolvedQuality,type ShapeState} from './geometry.ts';
import {vertexSource,fragmentSource} from './shaders.ts';
export interface DrawMetrics {meshVertices:number;filamentVertices:number;particles:number;drawCalls:number;bufferBytes:number}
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
interface BufferPart {vao:WebGLVertexArrayObject;buffer:WebGLBuffer;count:number;mode:number}
export class GLEngine implements Engine {
  readonly kind='webgl2';
  #gl:WebGL2RenderingContext;
  #program:WebGLProgram;
  #buffers:BufferPart[]=[];
  #uniforms:Record<string,WebGLUniformLocation|null>={};
  #layout:PresenceLayout;
  #counts:DrawMetrics;
  constructor(gl:WebGL2RenderingContext,quality:ResolvedQuality,layout:PresenceLayout){
    this.#gl=gl;this.#layout=layout;this.#program=program(gl);
    const data=createGeometry(quality,layout);
    this.#counts={meshVertices:data.mesh.length/5,filamentVertices:data.filaments.length/5,particles:data.particles.length/5,
      drawCalls:4,bufferBytes:data.mesh.byteLength+data.filaments.byteLength+data.particles.byteLength+data.glow.byteLength};
    try{
      this.#part(data.mesh,gl.TRIANGLES);
      this.#part(data.filaments,gl.LINES);
      this.#part(data.particles,gl.POINTS);
      this.#part(data.glow,gl.POINTS);
      for(const u of ['u_size','u_dpr','u_time','u_phase','u_shape','u_tone','u_compact'])this.#uniforms[u]=gl.getUniformLocation(this.#program,u);
      gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.enable(gl.BLEND);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFuncSeparate(gl.ONE,gl.ONE,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
      gl.clearColor(0,0,0,0);
    }catch(error){this.dispose();throw error;}
  }
  #part(data:Float32Array,mode:number):void{
    const gl=this.#gl,vao=gl.createVertexArray(),buffer=gl.createBuffer();
    if(!vao||!buffer){if(vao)gl.deleteVertexArray(vao);if(buffer)gl.deleteBuffer(buffer);throw Error('Geometry buffer allocation failed');}
    gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
    gl.bufferData(gl.ARRAY_BUFFER,data,gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,4,gl.FLOAT,false,20,0);
    gl.enableVertexAttribArray(1);gl.vertexAttribPointer(1,1,gl.FLOAT,false,20,16);
    gl.bindVertexArray(null);
    this.#buffers.push({vao,buffer,count:data.length/5,mode});
  }
  draw(time:number,phase:number,shape:ShapeState,dpr:number):void{
    const g=this.#gl,u=this.#uniforms;
    g.viewport(0,0,g.drawingBufferWidth,g.drawingBufferHeight);g.clear(g.COLOR_BUFFER_BIT);
    g.useProgram(this.#program);
    g.uniform2f(u.u_size??null,g.drawingBufferWidth,g.drawingBufferHeight);
    g.uniform1f(u.u_dpr??null,dpr);g.uniform1f(u.u_time??null,time);g.uniform1f(u.u_phase??null,phase);
    g.uniform4f(u.u_shape??null,shape.spread,shape.lift,shape.motion,shape.light);
    g.uniform2f(u.u_tone??null,shape.warmth,shape.level);g.uniform1f(u.u_compact??null,this.#layout==='compact'?1:0);
    for(const b of this.#buffers){g.bindVertexArray(b.vao);g.drawArrays(b.mode,0,b.count);}
    g.bindVertexArray(null);
  }
  counts():DrawMetrics{return {...this.#counts};}
  dispose():void{
    const g=this.#gl;
    for(const b of this.#buffers){g.deleteVertexArray(b.vao);g.deleteBuffer(b.buffer);}
    this.#buffers=[];g.deleteProgram(this.#program);
  }
}
