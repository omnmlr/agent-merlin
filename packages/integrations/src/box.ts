import { createHash, randomUUID } from "node:crypto";
import { GatewayClient } from "./gateway.ts";
import { authorize, boundedId, invalid, isRecord, record, projectScope, MiB, IntegrationError, badResponse, type AuthorizeOperation, type ProjectScope } from "./http.ts";

export const BOX_UPLOAD_LIMIT = 50 * MiB; // includes multipart framing
export const BOX_DOWNLOAD_RESPONSE_LIMIT = 64 * MiB;
const MAX_ARCHIVE_BYTES = 128 * MiB; // explicit per-operation application cap
function numericId(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^[0-9]{1,30}$/.test(value)) invalid("box","Invalid Box " + label + ".");
  return value;
}
function digest(algorithm: "sha256" | "sha1", bytes: Uint8Array) { return createHash(algorithm).update(bytes).digest("hex"); }
function fileName(original: string): string {
  if (typeof original !== "string" || !original.trim() || original.length > 255 || /[\/\\\r\n\u0000]/.test(original)) invalid("box","Invalid archive filename.");
  const safe = original.normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g,"-").replace(/^\.+/,"").slice(0,80);
  if (!safe) invalid("box","Archive filename contains no safe characters.");
  return safe;
}
function mime(value: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9.+-]+\/[A-Za-z0-9.+-]+$/.test(value)) invalid("box","Invalid content type.");
  return value;
}
export interface BoxArtifact {
  id: string; kind: string; uri: string; revision: number; sha256: string;
  boxFileId: string; folderId: string; projectId: string; tenantId: string; name: string; size: number;
}
export interface UploadArtifact {
  id: string; kind: string; revision: number; filename: string; mimeType: string; bytes: Uint8Array;
}
interface BoxMetadata { id: string; name: string; parentId: string; size: number; sha1?: string }
function metadata(value: unknown): BoxMetadata {
  const r = record(value,"box");
  if (typeof r.id !== "string" || !/^[0-9]{1,30}$/.test(r.id) || typeof r.name !== "string" ||
      !Number.isSafeInteger(r.size) || Number(r.size) < 0 || !isRecord(r.parent) || typeof r.parent.id !== "string") badResponse("box","Box metadata was missing file identity, folder or size.");
  if (r.sha1 !== undefined && (typeof r.sha1 !== "string" || !/^[0-9a-f]{40}$/i.test(r.sha1))) badResponse("box","Invalid Box SHA-1.");
  return {id:r.id,name:r.name,parentId:r.parent.id,size:Number(r.size),...(typeof r.sha1 === "string" ? {sha1:r.sha1.toLowerCase()}:{})};
}
export class BoxArchive {
  #gateway: GatewayClient; #folderId: string; #scope: Readonly<ProjectScope>; #authorize: AuthorizeOperation;
  constructor(gateway: GatewayClient, config: {scope: ProjectScope; folderId: string; authorize: AuthorizeOperation}) {
    if (gateway.provider !== "box") invalid("box","Wrong gateway provider.");
    this.#gateway = gateway; this.#scope = projectScope(config.scope,"box");
    this.#folderId = numericId(config.folderId,"folder");
    if (/^0+$/.test(this.#folderId)) invalid("box","Use a dedicated non-root archive folder.");
    this.#authorize = config.authorize;
  }
  availability() { return this.#gateway.availability(); }
  async checkFolder(): Promise<{folderId:string; verified:boolean}> {
    await authorize(this.#authorize,{provider:"box",operation:"verify-folder",scope:this.#scope});
    const result = record(await this.#gateway.json("/2.0/folders/" + this.#folderId + "?fields=id,type",{retryReads:true}),"box");
    if (result.id !== this.#folderId || result.type !== "folder") badResponse("box","Box archive folder could not be verified.");
    this.#gateway.markVerified();
    return {folderId:this.#folderId,verified:true};
  }
  async #getMetadata(fileId: string): Promise<BoxMetadata> {
    const r = metadata(await this.#gateway.json("/2.0/files/" + numericId(fileId,"file") + "?fields=id,name,parent,size,sha1",{retryReads:true}));
    if (r.id !== fileId || r.parentId !== this.#folderId) throw new IntegrationError("box","restricted","File is not inside this project's archive folder.");
    return r;
  }
  async upload(input: UploadArtifact): Promise<BoxArtifact> {
    const id = boundedId(input.id,"box","artifact");
    const kind = boundedId(input.kind,"box","artifact kind");
    if (!Number.isSafeInteger(input.revision) || input.revision < 0) invalid("box","Invalid artifact revision.");
    const original = fileName(input.filename), contentType = mime(input.mimeType);
    if (!(input.bytes instanceof Uint8Array)) invalid("box","Expected artifact bytes.");
    if (input.bytes.byteLength >= BOX_UPLOAD_LIMIT) throw new IntegrationError("box","too_large","Box gateway upload limit is 50 MiB including multipart framing.");
    // Copy to ensure the bytes being hashed are the exact bytes transmitted.
    const bytes = Buffer.from(input.bytes);
    const hash = digest("sha256",bytes);
    const name = id.slice(0,40) + "-r" + input.revision + "-" + hash + "-" + original;
    const boundary = "merlin-" + randomUUID();
    const attributes = JSON.stringify({name, parent:{id:this.#folderId}});
    // Box requires attributes first. Explicit framing allows exact request size
    // checks, unlike an opaque FormData serializer with unknown overhead.
    const prefix = Buffer.from("--"+boundary+"\r\nContent-Disposition: form-data; name=\"attributes\"\r\n\r\n"+attributes+"\r\n--"+boundary+"\r\nContent-Disposition: form-data; name=\"file\"; filename=\""+name+"\"\r\nContent-Type: "+contentType+"\r\n\r\n");
    const suffix = Buffer.from("\r\n--"+boundary+"--\r\n");
    const size = prefix.byteLength + bytes.byteLength + suffix.byteLength;
    if (size > BOX_UPLOAD_LIMIT) throw new IntegrationError("box","too_large","Box gateway upload limit is 50 MiB including multipart framing.");
    await authorize(this.#authorize,{provider:"box",operation:"archive-upload",scope:this.#scope,bytes:size});
    const body = Buffer.concat([prefix,bytes,suffix],size);
    // Gateway upload path is not the upstream Box metadata API prefix.
    // Always create a fresh immutable item; never hit the version/overwrite route.
    const result = record(await this.#gateway.json("/upload/files/content?fields=id,name,parent,size,sha1",{method:"POST",headers:{"content-type":"multipart/form-data; boundary="+boundary},body:new Uint8Array(body),timeoutMs:120000}),"box");
    if (!Array.isArray(result.entries) || result.entries.length !== 1 || !isRecord(result.entries[0]) || typeof result.entries[0].id !== "string") badResponse("box","Upload did not return an exact file.");
    const uploadedId = numericId(result.entries[0].id,"file");
    // Read back the resulting metadata. Do not retry POST on uncertain outcomes or
    // treat an HTTP conflict as success; the operator can reconcile by exact name.
    const observed = await this.#getMetadata(uploadedId);
    if (observed.name !== name || observed.size !== bytes.byteLength || observed.sha1 !== digest("sha1",bytes)) throw new IntegrationError("box","integrity","Uploaded Box file metadata does not match the intended bytes.");
    this.#gateway.markVerified();
    return {id,kind,revision:input.revision,uri:"box://files/"+uploadedId,sha256:hash,boxFileId:uploadedId,folderId:this.#folderId,projectId:this.#scope.projectId,tenantId:this.#scope.tenantId,name,size:bytes.byteLength};
  }
  async download(artifact: BoxArtifact): Promise<Buffer> {
    if (artifact.projectId !== this.#scope.projectId || artifact.tenantId !== this.#scope.tenantId || artifact.folderId !== this.#folderId) throw new IntegrationError("box","restricted","Artifact is outside this project's archive.");
    if (typeof artifact.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(artifact.sha256) || !Number.isSafeInteger(artifact.size) || artifact.size < 0 || artifact.uri !== "box://files/"+artifact.boxFileId) invalid("box","Artifact reference is invalid.");
    if (artifact.size > MAX_ARCHIVE_BYTES) throw new IntegrationError("box","too_large","Artifact exceeds bounded download size.");
    await authorize(this.#authorize,{provider:"box",operation:"archive-download",scope:this.#scope,bytes:artifact.size});
    const observed = await this.#getMetadata(artifact.boxFileId);
    if (observed.name !== artifact.name || observed.size !== artifact.size) throw new IntegrationError("box","integrity","Box file metadata changed.");
    const path = "/2.0/files/"+artifact.boxFileId+"/content";
    let bytes: Buffer;
    if (artifact.size <= BOX_DOWNLOAD_RESPONSE_LIMIT) {
      const response = await this.#gateway.request(path,{maxBytes:Math.max(1,artifact.size),timeoutMs:120000,retryReads:true});
      if (response.status !== 200) badResponse("box","Expected a complete file response.");
      bytes = response.bytes;
    } else {
      // Imported archive items may be larger than the upload route allows.
      // Enforce the exact Range response and verify the entire assembled digest.
      const parts: Buffer[] = [];
      for (let start=0;start<artifact.size;start+=32*MiB) {
        const end = Math.min(artifact.size-1,start+32*MiB-1);
        const response = await this.#gateway.request(path,{headers:{range:"bytes="+start+"-"+end},maxBytes:end-start+1,timeoutMs:120000,retryReads:true});
        if (response.status !== 206 || response.headers.get("content-range") !== "bytes "+start+"-"+end+"/"+artifact.size || response.bytes.byteLength !== end-start+1) badResponse("box","Invalid ranged response.");
        parts.push(response.bytes);
      }
      bytes = Buffer.concat(parts,artifact.size);
    }
    if (bytes.byteLength !== artifact.size || digest("sha256",bytes) !== artifact.sha256) throw new IntegrationError("box","integrity","Downloaded bytes do not match the pinned SHA-256.");
    this.#gateway.markVerified();
    return bytes;
  }
}

