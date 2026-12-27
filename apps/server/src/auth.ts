import { createHash, timingSafeEqual } from 'node:crypto';
import type { Authenticator, Principal, Role } from './types.ts';
import { id } from './validation.ts';

export interface FixtureIdentity { id: string; token: string; canCreateProject?: boolean }
function digest(s: string): Buffer { return createHash('sha256').update(s).digest(); }

/** Explicit local test authentication. No default tokens and no live WorkOS claim. */
export function createFixtureAuthenticator(identities: readonly FixtureIdentity[]): Authenticator {
  if (identities.length===0) throw new Error('Configure at least one local fixture identity');
  const entries=identities.map(identity=>{
    const subject=id(identity.id,'fixture subject');
    if(typeof identity.token!=='string'||identity.token.length<16||identity.token.length>512||/\s|[\x00-\x1f\x7f]/.test(identity.token)) throw new Error('Fixture tokens must be unique, non-whitespace strings of at least 16 characters');
    return {principal:{id:subject,canCreateProject:identity.canCreateProject===true},hash:digest(identity.token)};
  });
  if(new Set(entries.map(e=>e.principal.id)).size!==entries.length||new Set(entries.map(e=>e.hash.toString('hex'))).size!==entries.length) throw new Error('Fixture identities and tokens must be unique');
  return {
    mode:'local-fixture',
    knownSubject:subject=>entries.some(e=>e.principal.id===subject),
    authenticate(headers):Principal|null {
      const h=headers.authorization;
      if(typeof h!=='string') return null;
      const match=/^Bearer ([^\s]{1,512})$/i.exec(h);
      if(!match?.[1]) return null;
      const candidate=digest(match[1]);
      let result:Principal|null=null;
      for(const e of entries) if(timingSafeEqual(candidate,e.hash)) result={...e.principal};
      return result;
    }
  };
}

const rank:Record<Role,number>={viewer:0,collaborator:1,owner:2};
/** Intersect provider role ceiling and durable project ACL. */
export function capRole(a:Role,b:Role):Role {return rank[a]<=rank[b]?a:b;}
