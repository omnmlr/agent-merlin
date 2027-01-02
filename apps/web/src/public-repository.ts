export type PublicRepositoryAction={kind:'open-public-repository';repository:'omnmlr/open-chess';commit:string;readme:string;freshness:'live'|'snapshot'};
export function parsePublicRepository(value:unknown):PublicRepositoryAction|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const r=value as Record<string,unknown>;
  if(r.kind!=='open-public-repository'||r.repository!=='omnmlr/open-chess'||typeof r.commit!=='string'||!/^[a-f0-9]{40}$/.test(r.commit)||typeof r.readme!=='string'||!r.readme.trim()||r.readme.length>10000||(r.freshness!=='live'&&r.freshness!=='snapshot'))return null;
  return {kind:r.kind,repository:r.repository,commit:r.commit,readme:r.readme,freshness:r.freshness};
}
