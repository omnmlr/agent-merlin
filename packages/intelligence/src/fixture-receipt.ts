import { z } from 'zod';
import { parseActionRequest, parseEvent, parseId, parseJson, parseJsonRecord, parseSelection, parseSurface, type JsonRecord } from '@merlin/protocol';
import { check, digest, parseAgent } from './boundary.ts';
import type { Command, Receipt } from './types.ts';

/** Only the registered application fixtures covered by Core's existing
 * historical receipt endpoint. No new action, capability or executable route. */
const fixtureActions = new Set(['fixture.increment', 'fixture.rename', 'fixture.inspect', 'fixture.send-message', 'fixture.reset', 'fixture.run-regression']);
const id = z.string().transform(parseId);
const opaque = z.string().min(1).max(180).regex(/^[^\x00-\x1f\x7f]+$/);
const rev = z.int().nonnegative();
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const anchor = z.strictObject({ surfaceId: id, revision: rev, objectId: id.optional() });
const base = { requestId: id, projectId: id, projectRevision: rev, jobId: id, basis: hex };
const session = { sessionId: id, threadId: opaque };
const instruction = {
  prompt: z.string().min(1).max(24000).refine(s => !!s.trim()),
  target: anchor.nullable(), selection: z.unknown().transform(v => v === null ? null : parseSelection(v)),
};
const commandSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...base, kind: z.literal('open'), workerId: id }),
  z.strictObject({ ...base, kind: z.literal('resume'), ...session }),
  z.strictObject({ ...base, kind: z.literal('submit'), ...session, ...instruction }),
  z.strictObject({ ...base, kind: z.literal('steer'), ...session, ...instruction, expectedTurnId: opaque }),
  z.strictObject({ ...base, kind: z.literal('interrupt'), ...session, expectedTurnId: opaque }),
  z.strictObject({ ...base, kind: z.literal('action'), request: z.unknown().transform(parseActionRequest) }),
]);

export type FixtureReceiptWire = Readonly<{
  command: Command; kind: 'managed' | 'action'; path: string; body: JsonRecord;
  binding: JsonRecord; fingerprint: string; lookupPath: string;
}>;

/** A single pure, bounded wire derivation for both execution and read-only
 * reconciliation. The original command is snapshotted before any await. Never
 * derive historical identity from a refreshed workspace or latest turn. */
export function fixtureReceiptWire(raw: Command, projectId: string): FixtureReceiptWire {
  const command: Command = commandSchema.parse(parseJson(raw));
  check(command.projectId === projectId, 'foreign_command');
  const { requestId, jobId, basis, projectRevision } = command;
  const prefix = '/api/projects/' + projectId;
  const binding = parseJsonRecord({ expectedProjectRevision: projectRevision, jobId,
    decisionFingerprint: basis, expectedThreadId: command.kind === 'open' || command.kind === 'action' ? null : command.threadId });
  const kind = command.kind === 'action' ? 'action' : 'managed';
  let path: string, data: JsonRecord;
  if (command.kind === 'action') {
    check(command.request.projectId === projectId && command.request.id === requestId, 'action_correlation');
    check(fixtureActions.has(command.request.actionId), 'unregistered_fixture_action');
    path = prefix + '/actions';
    data = parseJsonRecord(command.request);
  } else {
    data = { requestId };
    path = prefix + '/agents';
    if (command.kind === 'open') data.workerId = command.workerId;
    else {
      path += '/' + command.sessionId + '/' + command.kind;
      if (command.kind === 'steer' || command.kind === 'interrupt') data.expectedTurnId = command.expectedTurnId;
      if (command.kind === 'submit' || command.kind === 'steer') {
        const { target, selection } = command;
        check(!target?.objectId || selection, 'selection_required');
        if (selection) check(target?.objectId === selection.objectId && target.surfaceId === selection.surfaceId &&
          target.revision === selection.surfaceRevision && selection.projectId === projectId, 'selection_scope');
        data.prompt = command.prompt;
        data.selection = selection ? parseJsonRecord(selection) : null;
      }
    }
  }
  const body = parseJsonRecord({ ...data, fixtureBinding: binding });
  const fingerprint = digest(body);
  const q = new URLSearchParams({ kind, fingerprint, jobId, decisionFingerprint: basis });
  const lookupPath = prefix + '/operations/' + requestId + '?' + q.toString();
  return { command, kind, path, body, binding, fingerprint, lookupPath };
}

function exactKeys(value: JsonRecord, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}
function equal(a: unknown, b: unknown): boolean { return digest(a) === digest(b); }
const unknown = (): Receipt => ({ status: 'unknown' });
// Only Core's durable pre-effect errors relevant to the named fixture controls
// are recognized. A failed POST, unavailable lookup, or absent receipt is not
// a definitive rejection.
const rejectionCodes: Readonly<Record<string, 'stale' | 'denied' | 'unavailable'>> = Object.freeze({
  turn_mismatch: 'stale', managed_agent_detached: 'stale', managed_workspace_claimed: 'stale',
  managed_scope_mismatch: 'denied', managed_worker_not_found: 'unavailable', managed_worker_unavailable: 'unavailable',
  managed_state_not_private: 'unavailable', managed_state_not_isolated: 'unavailable',
  managed_workspace_not_isolated: 'unavailable', managed_writer_locked: 'unavailable',
});

/** Map only a matching complete durable Core fixture receipt. This describes
 * historical admission/effect, never the latest agent phase or terminal state.
 * Any malformed, incompatible, mismatched or unknown response stays unknown. */
export function validateFixtureHistorical(raw: unknown, wire: FixtureReceiptWire, actorId: string): Receipt {
  try {
    const r = parseJsonRecord(raw), c = wire.command;
    if (r.status === 'unknown') return unknown();
    const keys = ['status','kind','requestId','projectId','actorId','historical','outcome','requestFingerprint','binding','receipt'];
    check(exactKeys(r, c.kind==='action' ? keys : [...keys,'operation','sessionId']) && r.status==='complete' &&
      r.kind===wire.kind && r.requestId===c.requestId && r.projectId===c.projectId && r.actorId===actorId &&
      r.historical===true && r.requestFingerprint===wire.fingerprint, 'receipt_identity');
    const b = parseJsonRecord(r.binding),common = ['projectId','actorId','requestId','kind','operation','requestFingerprint','fixtureBinding'];
    check(b.projectId===c.projectId && b.actorId===actorId && b.requestId===c.requestId && b.kind===wire.kind &&
      b.operation===c.kind && b.requestFingerprint===wire.fingerprint && equal(b.fixtureBinding,wire.binding),'receipt_binding');
    const receipt = parseJsonRecord(r.receipt);
    if (c.kind==='action') {
      check(exactKeys(b,[...common,'surfaceId','actionId','expectedSurfaceRevision']) && b.surfaceId===c.request.surfaceId &&
        b.actionId===c.request.actionId && b.expectedSurfaceRevision===c.request.expectedRevision && r.outcome==='applied', 'action_binding');
      check(exactKeys(receipt,['id','surface','result','event','replayed']) && receipt.id===c.requestId && receipt.replayed===false, 'action_receipt');
      const e=parseEvent(receipt.event), frame=parseSurface(receipt.surface);
      const desc=frame.actions.find(a=>a.id===c.request.actionId);
      check(desc && e.source==='system' && e.projectId===c.projectId && Number.isSafeInteger(e.seq) && e.seq!>0 &&
        e.type===(desc.mutates?'surface.updated':'action.completed') && exactKeys(e.payload,['surface','actionId','requestId','result']) &&
        e.payload.requestId===c.requestId && e.payload.actionId===c.request.actionId && frame.projectId===c.projectId && frame.id===c.request.surfaceId &&
        frame.revision===c.request.expectedRevision+Number(desc.mutates) && frame.kind==='simulator' && frame.state.fixture===true &&
        equal(e.payload.surface,frame) && equal(e.payload.result,receipt.result), 'action_evidence');
      return {status:'applied',requestId:c.requestId,event:e};
    }
    const sessionId = c.kind==='open'?null:c.sessionId, threadId = c.kind==='open'?null:c.threadId;
    const expectedTurn = c.kind==='steer'||c.kind==='interrupt'?c.expectedTurnId:null;
    check(exactKeys(b,[...common,'workerId','sessionId','threadId','expectedTurnId']) && b.sessionId===sessionId && b.threadId===threadId &&
      b.expectedTurnId===expectedTurn && r.sessionId===sessionId && r.operation===c.kind &&
      (c.kind!=='open'||b.workerId===c.workerId),'managed_binding');
    const workerId=parseId(b.workerId);
    const body=parseJsonRecord(receipt.body);
    check(exactKeys(receipt,['httpStatus','body'])&&body.replayed===false,'managed_receipt');
    if(r.outcome==='rejected'){
      const error=parseJsonRecord(body.error),code=error.code;
      check(typeof receipt.httpStatus==='number'&&Number.isSafeInteger(receipt.httpStatus)&&receipt.httpStatus>=400&&receipt.httpStatus<=599&&typeof code==='string'&&Object.hasOwn(rejectionCodes,code),'managed_rejection');
      return {status:'rejected',requestId:c.requestId,code:rejectionCodes[code]!};
    }
    check(r.outcome==='accepted'&&(receipt.httpStatus===200||receipt.httpStatus===201),'managed_outcome');
    const rawAgent=parseJsonRecord(body.agent),agent=parseAgent(rawAgent,c.projectId);
    check(rawAgent.provider==='codex'&&rawAgent.providerVerified===false&&agent.mode==='fixture'&&agent.workerId===workerId,'fixture_agent');
    check(c.kind==='open'?agent.workerId===c.workerId:agent.sessionId===sessionId&&agent.threadId===threadId,'agent_scope');
    if(c.kind==='open'||c.kind==='resume'){
      check(body.status==='available'&&body.mode==='fixture','session_admission');
      return {status:'accepted',requestId:c.requestId,agent};
    }
    check(body.operation===c.kind,'managed_operation');
    if(c.kind==='interrupt'){
      check(body.result==='requested'&&(agent.activeTurnId===c.expectedTurnId||agent.lastTurnId===c.expectedTurnId),'cancel_admission');
      return {status:'accepted',requestId:c.requestId,agent,turnId:c.expectedTurnId};
    }
    const submit=parseJsonRecord(body.result),turnId=opaque.parse(submit.turnId);
    parseId(submit.submissionId);
    check(submit.disposition===(c.kind==='steer'?'steered':'started')&&(agent.activeTurnId===turnId||agent.lastTurnId===turnId)&&
      (c.kind!=='steer'||turnId===c.expectedTurnId),'turn_admission');
    return {status:'accepted',requestId:c.requestId,agent,turnId};
  } catch { return unknown(); }
}
