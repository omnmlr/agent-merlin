import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CoreStore, createCoreServer, createFixtureAuthenticator } from '@merlin/server';
import { CoreHost, Intelligence } from '@merlin/intelligence';
import { workspace, catalog } from './world.mjs';

// Core deliberately requires private session storage and the synthetic worker
// to live outside the trusted working directory. Both are disposable.
export async function studio({ flags = '', isolate } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'merlin-intelligence-'));
  const workspaceRoot = join(root, 'worker'), stateDirectory = join(root, 'private');
  await mkdir(workspaceRoot, { mode: 0o700 });
  const actorId = 'director';
  const owner = { id: actorId, canCreateProject: true, token: randomUUID() };
  const viewer = { id: 'guest', canCreateProject: false, token: randomUUID() };
  const auth = createFixtureAuthenticator([owner, viewer]);
  const db = join(root, 'core.sqlite');
  let store = new CoreStore(db);
  const projectId = store.createProject('Local rehearsal', actorId).id;
  store.setMember(projectId, actorId, viewer.id, 'viewer');
  const trace = join(stateDirectory, 'trace.jsonl');
  const worker = {
    projectId, workerId: 'frontend', workspaceRoot, command: process.execPath,
    args: [fileURLToPath(new URL('../../agent-adapters/test/fixtures/fake-codex.mjs', import.meta.url))],
    fixtureEnv: { FIXTURE_TRACE_PATH: trace, FIXTURE_STATE_PATH: join(stateDirectory, 'worker.json'), FIXTURE_FLAGS: flags },
    requestTimeoutMs: 2200,
  };
  const actions = new Map([['clip.trim', {
    mutates: true, handle: ({ frame }, s) => {
      const state = structuredClone(s.state);
      state.objects.clip.out = frame;
      return { state, result: { frames: frame - state.objects.clip.in } };
    },
  }]]);
  let core, base;
  const open = async () => {
    core = createCoreServer({ auth, store, actions, managedAgents: { mode: 'fixture', stateDirectory, workers: [worker] } });
    core.server.listen(0, '127.0.0.1');
    await once(core.server, 'listening');
    base = 'http://127.0.0.1:' + core.server.address().port;
  };
  const close = async () => { await core.stop(); store.close(); };
  const transport = who => async (path, { body, method, signal }) => {
    const res = await fetch(base + path, {
      redirect: 'error', method, signal,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + who.token },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    await open();
    for (const item of workspace().surfaces) {
      if (item.id === 'editor') item.state.selectableObjects = { chip: { width: 88, y: 42 } };
      core.registerSurface(projectId, { ...item, projectId, revision: 0 });
    }
    const lineage = typeof store.preparedManagedInstruction === 'function' ? 'v1' : undefined;
    const host = new CoreHost({ projectId, actorId, managed: 'fixture', request: transport(owner), isolate, lineage });
    const database = join(root, 'engine.sqlite');
    return {
      host, actorId, projectId, database, root, lineage,
      viewer: new CoreHost({ projectId, actorId: viewer.id, request: transport(viewer) }),
      request: transport(owner), store: () => store,
      engine: () => new Intelligence({
        database, host, actorId, projectId, authorize: () => true,
        catalog: { workers: catalog.workers.slice(0, 1), tools: catalog.tools },
      }),
      async trace() { return (await readFile(trace, 'utf8')).trim().split('\n').map(JSON.parse); },
      async restart() { await close(); store = new CoreStore(db); await open(); },
      async close() { try { await close(); } finally { await rm(root, { recursive: true, force: true }); } },
      publish(values) {
        const current = store.getSurface(projectId, 'editor');
        Object.assign(current.state.objects.chip, values);
        Object.assign(current.state.selectableObjects.chip, values);
        current.artifact.revision++;
        current.artifact.uri = 'artifact://studio/' + current.artifact.revision;
        return core.registerSurface(projectId, current, current.revision);
      },
    };
  } catch (error) {
    if (core) await close();
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

export function ownerInput(lab, engine) {
  return body => {
    const seq = engine.snapshot().lastUserSeq + 1;
    return engine.input({ projectId: lab.projectId, actorId: lab.actorId, id: 'input-' + seq, seq,
      body: typeof body === 'string' ? { kind: 'text', text: body } : body });
  };
}
