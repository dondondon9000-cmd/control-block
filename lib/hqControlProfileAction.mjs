import {PATH,ACTIONS,TTL,ownerOK,keyOK,storedBeforeReason,profileFailureReasons,revOK,beforeDigest,phrase,parse,seal,inspect,same} from './controlProfileActionProtocol.mjs';
const json=(d,status=200)=>Response.json(d,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}});
const fail=(state,status,error)=>json({state,error},status);
const conflict=()=>fail('stale',409,'Profile field changed, preview expired, or exact change is no longer valid. Nothing new was changed.');
const uncertain=()=>fail('uncertain',503,'The approved field change could not be independently verified. Check Control Block before retrying.');
async function read(sql,action){
 const rows=action==='replace_future_vision'?await sql`SELECT xmin::text AS revision, future_vision AS field_value FROM profile WHERE id = 1 AND onboarded_at IS NOT NULL LIMIT 1`:await sql`SELECT xmin::text AS revision, obstacles AS field_value FROM profile WHERE id = 1 AND onboarded_at IS NOT NULL LIMIT 1`;
 if(!Array.isArray(rows)||rows.length!==1)throw Error('existing_row_invalid');
 if(!revOK(rows[0].revision))throw Error('existing_revision_invalid');
 const reason=storedBeforeReason(rows[0].field_value);
 if(reason){const e=Error(reason);if(reason==='existing_value_too_long')e.existingLength=rows[0].field_value.length;throw e;}
 return {revision:rows[0].revision,value:rows[0].field_value};
}
function write(sql,p,current){
 return p.action==='replace_future_vision'?sql`UPDATE profile SET future_vision = ${p.text} WHERE id = 1 AND onboarded_at IS NOT NULL AND xmin::text = ${current.revision} AND future_vision IS NOT DISTINCT FROM ${current.value} AND clock_timestamp() < to_timestamp(${p.expiresAt}::double precision / 1000.0) RETURNING xmin::text AS revision, future_vision AS field_value`:sql`UPDATE profile SET obstacles = ${p.text} WHERE id = 1 AND onboarded_at IS NOT NULL AND xmin::text = ${current.revision} AND obstacles IS NOT DISTINCT FROM ${current.value} AND clock_timestamp() < to_timestamp(${p.expiresAt}::double precision / 1000.0) RETURNING xmin::text AS revision, obstacles AS field_value`;
}
const newCode=()=>Array.from(crypto.getRandomValues(new Uint8Array(5)),b=>b.toString(16).padStart(2,'0')).join('');
export function createControlProfileAction({sql,key,ownerId,otherKeys=()=>[],clock=()=>Date.now(),makeCode=newCode}){
 return async req=>{
  const secret=key(),owner=ownerId(),url=new URL(req.url);
  if(!keyOK(secret)||otherKeys().includes(secret)||!ownerOK(owner)||!same(req.headers.get('authorization'),'Bearer '+secret))return fail('unauthorized',401,'Private scoped authorization required.');
  if(req.method!=='POST'||url.pathname!==PATH||url.search||req.headers.get('x-hq-private-view')!=='1'||!/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type')||''))return fail('invalid',403,'Invalid exact profile operation.');
  let p;try{const raw=await req.text();if(raw.length>8000)throw Error();p=parse(JSON.parse(raw));}catch{}
  if(!p)return fail('invalid',400,'Invalid exact profile operation.');
  if(p.operation==='status')return json({state:'ready',actions:ACTIONS,writes:false,requiresExactConfirmation:true});
  if(p.operation==='preview'){
   try{const current=await read(sql,p.action),now=clock(),code=makeCode();if(!Number.isSafeInteger(now)||!/^[a-f0-9]{10}$/.test(code))throw Error();if(current.value===p.text)return conflict();
    const payload={v:1,owner,action:p.action,text:p.text,revision:current.revision,beforeDigest:await beforeDigest(secret,p.action,current.revision,current.value),code,issuedAt:now,expiresAt:now+TTL};
    return json({state:'preview',action:p.action,before:current.value,after:p.text,revision:current.revision,ticket:await seal(secret,payload),confirmation:phrase(code),expiresAt:new Date(payload.expiresAt).toISOString(),writes:false});
   }catch(e){
    const reason=profileFailureReasons.includes(e?.message)?e.message:'preview_internal';
    // Never log or return a field value, SQL error text, token or stack.
    console.warn('Control profile preview unavailable:',reason);
    return json({state:'unavailable',error:'Could not verify the selected saved field. Nothing was changed.',reason,...(reason==='existing_value_too_long'&&Number.isSafeInteger(e?.existingLength)&&e.existingLength>64000?{existingLength:e.existingLength}:{})},503);
   }
  }
  const signed=await inspect(secret,owner,p.ticket,clock());
  if(!signed||!same(p.confirmation,phrase(signed.code)))return fail('invalid',409,'Exact confirmation did not match or the preview expired.');
  let before;
  try{before=await read(sql,signed.action);if(before.revision!==signed.revision||!same(await beforeDigest(secret,signed.action,before.revision,before.value),signed.beforeDigest)||before.value===signed.text)return conflict();}
  catch{return fail('unavailable',503,'Could not verify the selected saved field. Nothing was changed.');}
  const atWrite=clock();if(!Number.isSafeInteger(atWrite)||atWrite<signed.issuedAt||atWrite>=signed.expiresAt)return conflict();
  try{const rows=await write(sql,signed,before);if(Array.isArray(rows)&&rows.length===0)return conflict();if(!Array.isArray(rows)||rows.length!==1||rows[0].field_value!==signed.text||!revOK(rows[0].revision)||rows[0].revision===before.revision)return uncertain();
   const saved=await read(sql,signed.action);if(saved.revision!==rows[0].revision||saved.value!==signed.text)return uncertain();
   return json({state:'verified',verified:true,action:signed.action,after:saved.value,revision:saved.revision,writes:1,verifiedBy:'independent_readback'});
  }catch{return uncertain();}
 };
}