import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { IntegrationError, invalid, isRecord, requestBounded, safePath, parseJson, type FetchLike, type Provider, type RequestOptions } from "./http.ts";

export type GatewayProvider = "box" | "pinecone" | "deepgram";
export type AvailabilityState = "connected-unverified" | "verified" | "available" | "restricted" | "none" | "unavailable" | "ambiguous" | "not-configured";
export interface Availability { provider: Provider; state: AvailabilityState; message: string }
export interface GatewayDiscovery { availability: Availability; gatewayBaseUrl?: string }
export type FindConnector = (provider: GatewayProvider) => Promise<unknown>;
const execFileAsync = promisify(execFile);
export function validateGatewayBaseUrl(input: unknown, provider: GatewayProvider): string {
  if (typeof input !== "string" || input.length > 1024 || /[%\\\s]/.test(input) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(input)) invalid(provider, "Missing or invalid Sprite gateway URL.");
  let parsed: URL;
  try { parsed = new URL(input); } catch { invalid(provider, "Invalid Sprite gateway URL."); }
  // Sprites 2 local connector gateway. Never accept public URLs, credentials, query
  // strings, or arbitrary localhost requests as a source of implicit authorization.
  if (parsed!.origin !== "http://sprite.internal" || parsed!.username || parsed!.password || parsed!.search || parsed!.hash ||
      !/^\/v1\/gateway\/[A-Za-z0-9_.:-]+(?:\/[A-Za-z0-9_.:-]+)*\/?$/.test(parsed!.pathname) ||
      parsed!.pathname.includes("/../") || parsed!.pathname.includes("/./") || parsed!.pathname.endsWith("/list")) {
    invalid(provider, "Gateway URL must be a discovered Sprites 2 connector endpoint.");
  }
  return parsed!.href.replace(/\/$/, "");
}
export function connectorFromFind(provider: GatewayProvider, raw: unknown): GatewayDiscovery {
  const state = (s: AvailabilityState, message: string): GatewayDiscovery => ({availability:{provider,state:s,message}});
  if (!isRecord(raw) || typeof raw.match !== "string") return state("unavailable", "Connector discovery returned an unrecognized result.");
  if (raw.match === "restricted") return state("restricted", "This Sprite is not authorized for the connector.");
  if (raw.match === "available") return state("available", "A connector can be configured by an administrator.");
  if (raw.match === "none") return state("none", "No matching connector is configured.");
  if (raw.match !== "connected" || !isRecord(raw.connector)) return state("unavailable", "Connector discovery did not confirm access.");
  // Do not silently choose one account when discovery reports competing matches.
  if (Array.isArray(raw.candidates) && raw.candidates.length > 1) return state("ambiguous", "Multiple connections matched; configure an exact connection explicitly.");
  try {
    return {availability:{provider,state:"connected-unverified",message:"Sprite access is granted; data operations have not been tested."}, gatewayBaseUrl:validateGatewayBaseUrl(raw.connector.gateway_base_url,provider)};
  } catch { return state("unavailable", "Discovered endpoint was not a valid Sprites 2 connector URL."); }
}
async function defaultFind(provider: GatewayProvider): Promise<unknown> {
  // Fixed executable and provider enum, no shell. Never execute usage_snippet or
  // pass admin URLs/diagnostic stderr through to the user.
  const {stdout} = await execFileAsync("sprite-env", ["connectors", "find", provider], {timeout:5000, maxBuffer:256*1024, encoding:"utf8"});
  return JSON.parse(stdout);
}
export async function discoverGateway(provider: GatewayProvider, find: FindConnector = defaultFind, configuredBaseUrl?: string): Promise<GatewayDiscovery> {
  if (configuredBaseUrl) {
    try { return {availability:{provider,state:"connected-unverified",message:"Explicit connector endpoint configured; access and operations not tested."}, gatewayBaseUrl:validateGatewayBaseUrl(configuredBaseUrl,provider)}; }
    catch { return {availability:{provider,state:"unavailable",message:"Configured connector endpoint is invalid."}}; }
  }
  try { return connectorFromFind(provider, await find(provider)); }
  catch { return {availability:{provider,state:"unavailable",message:"Sprite connector discovery is unavailable."}}; }
}
export class GatewayClient {
  readonly provider: GatewayProvider;
  #base: string;
  #fetch: FetchLike;
  #kind: "native" | "injected";
  #verified = false;
  constructor(provider: GatewayProvider, gatewayBaseUrl: string, fetcher?: FetchLike) {
    if(new.target!==GatewayClient)invalid(provider,"Use a GatewayClient with an explicit injected transport rather than subclassing its dispatch methods.");
    if(fetcher!==undefined&&typeof fetcher!=="function")invalid(provider,"Invalid connector transport.");
    this.provider=provider;this.#base=validateGatewayBaseUrl(gatewayBaseUrl,provider);
    // Omitting the transport means the trusted host runtime's fetch at
    // construction. An explicitly supplied function is always injected, even
    // if it is identical to the current global fetch. Neither classification
    // nor the captured dispatch function can drift after construction.
    this.#kind=fetcher===undefined?"native":"injected";
    this.#fetch=fetcher??globalThis.fetch;
    Object.freeze(this);
  }
  transportKind(): "native" | "injected" {return this.#kind;}
  availability(): Availability {
    if(this.#kind==="injected")return {provider:this.provider,state:"connected-unverified",message:this.#verified?"Injected fixture response passed validation; no live provider operation verified.":"Injected fixture transport configured; live provider operations not verified."};
    return {provider:this.provider,state:this.#verified?"verified":"connected-unverified",message:this.#verified?"A real provider operation returned a validated response.":"Configured or discovered; operations not verified."};
  }
  // A provider adapter marks verified only after validating its specific response.
  markVerified() { this.#verified = true; }
  async request(path: string, options: RequestOptions = {}) {
    const headers = new Headers(options.headers);
    for (const key of ["authorization","api-key","x-api-key","cookie","proxy-authorization"]) {
      if (headers.has(key)) throw new IntegrationError(this.provider,"invalid_input","Credentials are forbidden on connector requests.");
    }
    try { return await requestBounded(this.provider,this.#fetch,this.#base + safePath(path,this.provider),{...options,headers}); }
    catch (error) { this.#verified = false; throw error; }
  }
  async json(path: string, options: RequestOptions = {}): Promise<unknown> {
    const r = await this.request(path,options); return parseJson(r.bytes,this.provider);
  }
}


// Adapter callers may inject only a transport function, not redefine request,
// validation or status methods after the mode was qualified. Private fields
// continue to hold mutable response-verification status.
Object.freeze(GatewayClient.prototype);

/** Check the exact branded immutable gateway used by SponsorWorkflows at
 * construction and dispatch, not a structural mock or an overridable method. */
export function assertGatewayTransport(gateway:unknown,provider:GatewayProvider,expected:"native"|"injected"):asserts gateway is GatewayClient {
  let valid=false;
  try{
    valid=gateway!==null&&typeof gateway==="object"&&Object.getPrototypeOf(gateway)===GatewayClient.prototype&&
      Object.isFrozen(gateway)&&GatewayClient.prototype.transportKind.call(gateway)===expected&&(gateway as GatewayClient).provider===provider;
  }catch{/* forged objects and proxies have no private gateway brand */}
  if(!valid)invalid(provider,"Fixture mode requires an immutable injected gateway; live mode requires an immutable native gateway.");
}
