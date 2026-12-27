// Ink is a spatial reference, not an action. A token is a one-shot local
// correlation ID; it is not a credential and does not grant any authority.
export interface InkScope { projectId:string; surfaceId:string; revision:number }
export interface InkPin extends InkScope { token:string }
export const fixtureInkObjects=['hero.cta','hero.heading','hero.card'] as const;
export const isFixtureInkObject=(value:unknown):value is typeof fixtureInkObjects[number] =>
  fixtureInkObjects.some(id=>value===id);
const isSafeRevision=(value:number)=>Number.isSafeInteger(value)&&value>=0;
export function pinInk(scope:InkScope,token:string):InkPin {
  if(!scope.projectId||!scope.surfaceId||!isSafeRevision(scope.revision)||!token)throw new Error('Invalid ink scope');
  return {...scope,token};
}
export function sameInkScope(pin:InkPin|null,scope:InkScope):pin is InkPin {
  return !!pin&&pin.projectId===scope.projectId&&pin.surfaceId===scope.surfaceId&&pin.revision===scope.revision;
}
// The host must also verify the exact trusted frame source, opaque origin and
// channel. A same-revision receipt from an earlier stroke is not current.
export function acceptsInkReceipt(pin:InkPin|null,scope:InkScope,payload:Record<string,unknown>):boolean {
  return sameInkScope(pin,scope)&&payload.revision===pin.revision&&payload.inkToken===pin.token;
}

// Distinct explicit choice correlation; a gesture receipt is not a choice receipt.
export function acceptsFixtureChoiceReceipt(pin:InkPin|null,scope:InkScope,payload:Record<string,unknown>):boolean {
  return sameInkScope(pin,scope)&&payload.revision===pin.revision&&payload.token===pin.token;
}
export function validFixtureChoiceIds(value:unknown):value is string[] {
  return Array.isArray(value)&&value.length<=fixtureInkObjects.length&&
    new Set(value).size===value.length&&value.every(isFixtureInkObject);
}
