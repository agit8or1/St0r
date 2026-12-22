/** customer-directory/1. Only supply rows explicitly shared with this authenticated peer. */
import { canonicalJson, sha256Hex, ConnectError } from './index.ts';
import type { SyncBinding } from './sync.ts';

type DirectoryBinding = Pick<SyncBinding,'owner_id'|'connection_id'|'peer_installation'|'active'|'negotiated'|'scopes'>;
type CustomerLink = {local_id:string; local_label:string; last_label:string};
const hash = (v:unknown[]) => sha256Hex(canonicalJson(v));

export function customerDirectory(negotiated:Record<string,number>, scopes:string[], shared:unknown) {
  if (negotiated['customer-directory'] !== 1 || !Array.isArray(scopes) || !scopes.includes('customers:discover'))
    throw new ConnectError('insufficient_scope','customer directory unavailable',403);
  if (!Array.isArray(shared) || shared.length > 500)
    throw new ConnectError('invalid_request','expected at most 500 customers');
  const seen = new Set<string>();
  const customers = shared.map(row => {
    for (const field of ['id','label']) {
      const v = row?.[field];
      if (typeof v !== 'string' || !/[^ ]/.test(v) || [...v].length > (field === 'id' ? 128 : 200) || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(v))
        throw new ConnectError('invalid_request','invalid customer field');
    }
    if (seen.has(row.id)) throw new ConnectError('invalid_request','duplicate customer id');
    seen.add(row.id);
    return {id:row.id as string,label:row.label as string};
  });
  return {customers};
}

export async function previewCustomers(b:DirectoryBinding, response:{customers:unknown},
    lookup:(key:string)=>Promise<CustomerLink|null>) {
  const scope = [b.owner_id,b.connection_id,b.peer_installation];
  if (b.active !== true || !scope.every(v => typeof v === 'string' && v.length))
    throw new ConnectError('invalid_request','inactive customer connection',403);
  const {customers} = customerDirectory(b.negotiated,b.scopes,response.customers);
  const plan = [];
  for (const row of customers) {
    const key = hash([...scope,row.id]);
    const link = await lookup(key);
    const action = !link ? 'new' : row.label === link.local_label ? 'unchanged' :
      link.local_label === link.last_label ? 'rename' : 'conflict';
    plan.push({...row,key,action,local_id:link?.local_id ?? null,review:hash([key,row.label,link])});
  }
  return plan;
}

/** Run under host lock. write must persist the customer and its link in the same transaction. */
export async function applyCustomer(b:DirectoryBinding, response:{customers:unknown},
    lookup:(key:string)=>Promise<CustomerLink|null>, decision:{action:string;review:string;local_id?:string},
    write:(action:string,row:Awaited<ReturnType<typeof previewCustomers>>[number],target:string|null)=>Promise<void>) {
  if (decision.action === 'skip') return 'skipped';
  for (const row of await previewCustomers(b,response,lookup)) {
    if (row.review !== decision.review) continue;
    const action = decision.action;
    const target = action === 'link' ? decision.local_id ?? null : row.local_id;
    if ((row.action === 'new' && (action === 'create' || (action === 'link' && typeof target === 'string' && target))) ||
        (row.action === 'rename' && action === 'rename' && target)) {
      await write(action,row,target);
      return 'applied';
    }
  }
  throw new ConnectError('conflict','refresh customer preview',409);
}
