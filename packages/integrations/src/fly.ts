import { authorize, boundedId, invalid, record, isRecord, parseJson, requestBounded, jsonBody, IntegrationError, badResponse, type AuthorizeOperation, type FetchLike } from "./http.ts";
import type { Availability } from "./gateway.ts";
const SPRITES_API="https://api.sprites.dev";
const VERSION="2026-12-01";
export type SpriteStatus="cold"|"warm"|"running"|"suspended"|"deleting"|"error";
export interface SpriteInspection {name:string; organization:string; status:SpriteStatus; backend:"sprites_2"; currentCheckpointId?:string}
export interface Checkpoint {id:string;createdAt:string|null;comment:string|null}
function spriteName(value:string):string {
  if(typeof value!=="string"||!/^[a-z0-9][a-z0-9-]{0,62}$/.test(value)) invalid("fly","Invalid Sprite name.");
  return value;
}
function checkpointRecord(raw:unknown):Checkpoint{
  const r=record(raw,"fly");
  if(typeof r.id!=="string"||(r.create_time!==null&&typeof r.create_time!=="string")||(r.comment!==null&&typeof r.comment!=="string"))badResponse("fly","Invalid checkpoint metadata.");
  return {id:r.id,createdAt:r.create_time as string|null,comment:r.comment as string|null};
}
export class FlySpritesClient {
  #token:string; #org:string; #allowed:Set<string>; #authorize:AuthorizeOperation; #fetch:FetchLike; #verified=false;
  // Keep this operator-side, separate from generated code/sandbox workers.
  // No create/delete, billing changes, exec, public exposure, or destructive restore.
  constructor(config:{token:string;organization:string;allowedSprites:readonly string[];authorize:AuthorizeOperation;fetch?:FetchLike}) {
    if(typeof config.token!=="string"||!/^fm2_[^\s]{6,2048}$/.test(config.token))invalid("fly","A scoped Sprites 2 token is required.");
    this.#token=config.token;this.#org=boundedId(config.organization,"fly","organization");
    if(!Array.isArray(config.allowedSprites)||!config.allowedSprites.length||config.allowedSprites.length>20)invalid("fly","Configure an explicit Sprite allowlist.");
    this.#allowed=new Set(config.allowedSprites.map(spriteName));this.#authorize=config.authorize;this.#fetch=config.fetch??fetch;
  }
  availability():Availability{return {provider:"fly",state:this.#verified?"verified":"connected-unverified",message:this.#verified?"An allowed Sprite was inspected successfully.":"Operator-side lifecycle client configured; not verified."};}
  #name(name:string){if(!this.#allowed.has(spriteName(name)))throw new IntegrationError("fly","restricted","Sprite is outside the configured management allowlist.");return name;}
  #headers(){return {"Authorization":"Bearer "+this.#token,"Sprites-Api-Version":VERSION,"Content-Type":"application/json"};}
  async #get(name:string,path:string):Promise<unknown>{
    const result=await requestBounded("fly",this.#fetch,SPRITES_API+"/v1/sprites/"+this.#name(name)+path,{headers:this.#headers(),retryReads:true});
    return parseJson(result.bytes,"fly");
  }
  async #post(name:string,path:string,body:unknown):Promise<void>{
    const result=await requestBounded("fly",this.#fetch,SPRITES_API+"/v1/sprites/"+this.#name(name)+path,{method:"POST",headers:{...this.#headers(),Accept:"application/x-ndjson"},body:jsonBody(body,"fly"),timeoutMs:120000});
    // Sprites 2 returns NDJSON; accept no empty/malformed result, and verify the
    // final state through a subsequent GET before reporting a completed operation.
    const lines=result.bytes.toString("utf8").split(/\r?\n/).filter(Boolean);
    if(!lines.length||lines.length>1000)badResponse("fly","Missing lifecycle result.");
    for(const line of lines){
      let parsed:unknown;try{parsed=JSON.parse(line);}catch{badResponse("fly","Malformed lifecycle result.");}
      if(!isRecord(parsed))badResponse("fly","Malformed lifecycle event.");
      if(parsed.type==="error"||parsed.error)throw new IntegrationError("fly","upstream","Fly lifecycle operation reported an error.");
    }
  }
  async inspect(name:string):Promise<SpriteInspection>{
    name=this.#name(name);await authorize(this.#authorize,{provider:"fly",operation:"inspect-sprite",spriteName:name});
    const raw=record(await this.#get(name,""),"fly");
    const sprite=isRecord(raw.data)?raw.data:raw;
    if(sprite.name!==name||sprite.organization!==this.#org||sprite.backend!=="sprites_2"||typeof sprite.status!=="string"||!["cold","warm","running","suspended","deleting","error"].includes(sprite.status))badResponse("fly","Unexpected Sprite identity, backend or status.");
    this.#verified=true;
    return {name,organization:this.#org,backend:"sprites_2",status:sprite.status as SpriteStatus,...(typeof sprite.current_checkpoint_id==="string"?{currentCheckpointId:sprite.current_checkpoint_id}:{})};
  }
  async listCheckpoints(name:string):Promise<Checkpoint[]>{
    name=this.#name(name);await authorize(this.#authorize,{provider:"fly",operation:"list-checkpoints",spriteName:name});
    const rows=await this.#get(name,"/checkpoints");
    if(!Array.isArray(rows))badResponse("fly","Invalid checkpoint listing.");
    return rows.map(checkpointRecord);
  }
  async checkpoint(name:string,id:string,comment:string="Merlin approved checkpoint"):Promise<Checkpoint>{
    name=this.#name(name);id=boundedId(id,"fly","checkpoint");
    if(typeof comment!=="string"||Buffer.byteLength(comment)>512)invalid("fly","Checkpoint comment exceeds limit.");
    await authorize(this.#authorize,{provider:"fly",operation:"create-checkpoint",spriteName:name,checkpointId:id});
    // Check existing identity first: do not treat a preexisting checkpoint as a
    // newly created one. On uncertain transport outcomes do not retry blindly.
    if((await this.listCheckpoints(name)).some(item=>item.id===id))throw new IntegrationError("fly","conflict","Checkpoint already exists.");
    await this.#post(name,"/checkpoint",{id,comment});
    await authorize(this.#authorize,{provider:"fly",operation:"verify-checkpoint",spriteName:name,checkpointId:id});
    const observed=checkpointRecord(await this.#get(name,"/checkpoints/"+encodeURIComponent(id)));
    if(observed.id!==id||observed.comment!==comment)throw new IntegrationError("fly","integrity","Checkpoint read-back does not match the requested identity.");
    return observed;
  }
  async start(name:string):Promise<SpriteInspection>{
    name=this.#name(name);await authorize(this.#authorize,{provider:"fly",operation:"start-sprite",spriteName:name});
    // No cold start: preserve suspended memory when possible.
    await this.#post(name,"/start",{cold:false});
    const observed=await this.inspect(name);
    if(observed.status!=="running")throw new IntegrationError("fly","invalid_response","Sprite start was not confirmed by inspection.");
    return observed;
  }
  async stop(name:string):Promise<SpriteInspection>{
    name=this.#name(name);await authorize(this.#authorize,{provider:"fly",operation:"warm-stop-sprite",spriteName:name});
    await this.#post(name,"/stop",{cold:false,force:false});
    const observed=await this.inspect(name);
    if(!["cold","warm","suspended"].includes(observed.status))throw new IntegrationError("fly","invalid_response","Sprite stop was not confirmed by inspection.");
    return observed;
  }
}

