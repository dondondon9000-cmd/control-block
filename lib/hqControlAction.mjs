// Deliberately narrow private Control Block action service. Explicit owner
// preview + exact confirmation, no model, journal, reflections, profile reset,
// general SQL, schema changes, or inferred mental-health advice. The caller
// must be the owner-verified HQ service using its independent action key.
import {createHmac,timingSafeEqual,randomBytes} from 'node:crypto';
export const CONTROL_ACTION_PATH='/api/hq-control-action';
const HEADERS={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow'};
const actionNames=['append_plan_step','replace_plan_step','insert_plan_step','remove_plan_step'];
const MAX_STEPS=30,MAX_NEW_TEXT=500,MAX_EXISTING_TEXT=1200,TTL=120_000;
const json=(v,status=200)=>Response.json(v,{status,headers:HEADERS});
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const keys=(v,fields)=>plain(v)&&Object.keys(v).every(k=>fields.includes(k));
const exact=(v,fields)=>keys(v,fields)&&fields.every(k=>Object.hasOwn(v,k));
function equal(a,b){if(typeof a!=='string'||typeof b!=='string')return false;const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);}
function authenticated(req,key){
 const auth=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.get('authorization')||'');
 return typeof key==='string'&&/^[a-f0-9]{64}$/.test(key)&&!!auth&&equal(auth[1],key);
}
const credentialLiteral=/\b(?:sk-[A-Za-z0-9_-]{12,}|gsk_[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_-]{12,}|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_.-]{20,}|Bearer\s+[A-Za-z0-9_.-]{10,})\b/i;
const validText=(s,max)=>typeof s==='string'&&s.length>=1&&s.length<=max&&s.trim().length>0&&!/[\u0000-\u001f\u007f]/.test(s)&&!credentialLiteral.test(s);
const exactStep=s=>validText(s,MAX_NEW_TEXT)&&s===s.trim();
const validIndex=v=>Number.isInteger(v)&&v>=1&&v<=MAX_STEPS;
const validRevision=r=>typeof r==='string'&&/^\d{1,10}$/.test(r)&&Number(r)<=4294967295;
function operation(v){
 if(exact(v,['operation'])&&v.operation==='status')return v;
 if(v?.operation==='preview'&&actionNames.includes(v.action)){
  const wanted=v.action==='append_plan_step'?['operation','action','text']:['operation','action','text','stepIndex'];
  if(exact(v,wanted)&&exactStep(v.text)&&(v.action==='append_plan_step'||validIndex(v.stepIndex)))return v;
 }
 if(exact(v,['operation','ticket','confirmation'])&&v.operation==='confirm'&&typeof v.ticket==='string'&&v.ticket.length<=4096&&typeof v.confirmation==='string'&&v.confirmation.length<=80)return v;
 return null;
}
function digest(key,scope,data){return createHmac('sha256',key).update(scope+'.'+data).digest('hex');}
function fingerprint(key,revision,raw){return digest(key,'control-plan-current-v1',JSON.stringify([revision,raw]));}
function sign(key,payload){const part=Buffer.from(JSON.stringify(payload)).toString('base64url');return part+'.'+digest(key,'control-plan-preview-v1',part);}
function verifiedTicket(key,ticket,now){
 try{
  const [part,mac,extra]=ticket.split('.');
  if(extra!==undefined||!part||!mac||!equal(digest(key,'control-plan-preview-v1',part),mac))return null;
  const p=JSON.parse(Buffer.from(part,'base64url').toString('utf8'));
  if(!exact(p,['v','action','stepIndex','text','revision','currentDigest','code','issuedAt','expiresAt'])||
     p.v!==1||!actionNames.includes(p.action)||!validIndex(p.stepIndex)||!exactStep(p.text)||
     !validRevision(p.revision)||typeof p.currentDigest!=='string'||!/^[a-f0-9]{64}$/.test(p.currentDigest)||
     typeof p.code!=='string'||!/^[a-f0-9]{10}$/.test(p.code)||
     !Number.isSafeInteger(p.issuedAt)||!Number.isSafeInteger(p.expiresAt)||p.expiresAt-p.issuedAt!==TTL||
     p.issuedAt>now||p.expiresAt<=now)return null;
  return p;
 }catch{return null;}
}
function unpack(rows){
 if(!Array.isArray(rows)||rows.length!==1)throw Error('Saved plan unavailable');
 const row=rows[0],raw=row?.growth_plan;
 if(!validRevision(row?.revision)||typeof raw!=='string'||raw.length>36000)throw Error('Saved plan invalid');
 let steps;try{steps=JSON.parse(raw);}catch{throw Error('Saved plan invalid');}
 if(!Array.isArray(steps)||steps.length>MAX_STEPS||steps.some(s=>!validText(s,MAX_EXISTING_TEXT)))throw Error('Saved plan invalid');
 return {revision:row.revision,raw,steps};
}
async function readCurrent(sql){
 // Single profile row; do not touch journal content, future vision,
 // obstacles, gap observations, onboarding answers, or reflections.
 // PostgreSQL xmin is a row revision, so a change anywhere on the profile
 // (even changing a field back) invalidates an outstanding preview.
 return unpack(await sql`SELECT xmin::text AS revision, growth_plan FROM profile WHERE id = 1 AND onboarded_at IS NOT NULL LIMIT 1`);
}
function candidate(action,stepIndex,s,steps){
 const i=action==='append_plan_step'?steps.length:stepIndex-1;
 if(action==='append_plan_step'&&(i>=MAX_STEPS||stepIndex!==i+1))return null;
 if(['replace_plan_step','remove_plan_step'].includes(action)&&(i<0||i>=steps.length))return null;
 if(action==='insert_plan_step'&&(i<0||i>steps.length||steps.length>=MAX_STEPS))return null;
 if(action==='remove_plan_step'){if(steps[i]!==s)return null;const copy=steps.slice();copy.splice(i,1);return {before:s,after:null,next:copy,stepIndex:i+1};}
 if(steps.some((t,j)=>(action!=='replace_plan_step'||j!==i)&&t.trim().toLowerCase()===s.toLowerCase()))return null;
 if(action==='replace_plan_step'&&steps[i]===s)return null;
 const copy=steps.slice();if(action==='append_plan_step')copy.push(s);else if(action==='insert_plan_step')copy.splice(i,0,s);else copy[i]=s;
 return {before:action==='replace_plan_step'?steps[i]:null,after:s,next:copy,stepIndex:i+1};
}
const confirmationFor=code=>'confirm control plan '+code;
const unavailable=()=>json({state:'unavailable',error:'The existing saved plan could not be verified. Nothing was changed.'},503);
const conflict=()=>json({state:'stale',error:'The plan changed, this preview is stale, or the exact step is no longer valid. Request a fresh preview. Nothing new was changed.'},409);
export function createControlActionHandler({sql,key,clock=()=>Date.now(),newCode=()=>randomBytes(5).toString('hex')}){
 if(typeof sql!=='function')throw Error('Missing action SQL adapter');
 return async function controlAction(req){
  if(req.method!=='POST'||new URL(req.url).pathname!==CONTROL_ACTION_PATH)return json({error:'Method or path not allowed'},405);
  const secret=typeof key==='function'?key():key;
  if(!authenticated(req,secret))return json({error:'Unauthorized'},401);
  if(req.headers.get('x-hq-private-view')!=='1')return json({error:'Private owner service required'},403);
  if(!req.headers.get('content-type')?.toLowerCase().startsWith('application/json'))return json({error:'Expected JSON'},415);
  if(new URL(req.url).search)return json({error:'Unexpected query parameters'},400);
  let cmd;
  try{const raw=await req.text();if(raw.length>8000)return json({error:'Request too large'},413);cmd=operation(JSON.parse(raw));}catch{}
  if(!cmd)return json({error:'Unsupported action or parameters'},400);
  if(cmd.operation==='status')return json({state:'ready',actions:actionNames,requiresExactConfirmation:true,readiness:'scoped action authentication verified; no plan data accessed',writes:false});
  const now=clock();if(!Number.isSafeInteger(now))return unavailable();
  if(cmd.operation==='preview'){
   try{
    const current=await readCurrent(sql);
    const index=cmd.action==='append_plan_step'?current.steps.length+1:cmd.stepIndex;
    const value=candidate(cmd.action,index,cmd.text,current.steps);
    if(!value)return json({state:'invalid',error:'That exact plan step is absent, duplicated, unchanged, or the plan is full. Nothing was changed.'},409);
    const code=newCode();if(typeof code!=='string'||!/^[a-f0-9]{10}$/.test(code))return unavailable();
    const payload={v:1,action:cmd.action,stepIndex:value.stepIndex,text:cmd.text,revision:current.revision,currentDigest:fingerprint(secret,current.revision,current.raw),code,issuedAt:now,expiresAt:now+TTL};
    return json({state:'preview',action:cmd.action,stepIndex:value.stepIndex,before:value.before,after:value.after,stepCountBefore:current.steps.length,stepCountAfter:value.next.length,revision:current.revision,confirmation:confirmationFor(code),ticket:sign(secret,payload),expiresAt:new Date(payload.expiresAt).toISOString(),writes:false,notice:'Only the selected growth-plan step would change. The original plan remains unchanged until exact confirmation.'});
   }catch{return unavailable();}
  }
  const signed=verifiedTicket(secret,cmd.ticket,now);
  if(!signed||!equal(cmd.confirmation,confirmationFor(signed.code)))return json({state:'invalid',error:'Exact confirmation was not verified or the preview expired. Nothing was changed.'},409);
  let current;
  try{current=await readCurrent(sql);}catch{return unavailable();}
  if(!equal(current.revision,signed.revision)||!equal(fingerprint(secret,current.revision,current.raw),signed.currentDigest))return conflict();
  const value=candidate(signed.action,signed.stepIndex,signed.text,current.steps);
  if(!value)return conflict();
  // Bind revision and exact raw prior value to one atomic query. No broad
  // updates and no schema change. A concurrent save or replay cannot match
  // the same xmin; even if it recreates identical plan contents.
  const beforeUpdate=clock();
  if(!Number.isSafeInteger(beforeUpdate)||beforeUpdate>=signed.expiresAt||beforeUpdate<signed.issuedAt)return conflict();
  const next=JSON.stringify(value.next);
  let saved;
  try{
   const rows=await sql`UPDATE profile SET growth_plan = ${next} WHERE id = 1 AND onboarded_at IS NOT NULL AND xmin::text = ${current.revision} AND growth_plan IS NOT DISTINCT FROM ${current.raw} AND clock_timestamp() < to_timestamp(${signed.expiresAt}::double precision / 1000.0) RETURNING xmin::text AS revision, growth_plan`;
   if(Array.isArray(rows)&&rows.length===0)return conflict();
   saved=unpack(rows);
  }catch{return json({state:'uncertain',error:'The plan update could not be independently confirmed. Do not retry automatically; check Control Block before creating another preview.'},503);}
  if(saved.raw!==next||equal(saved.revision,current.revision))return json({state:'uncertain',error:'Saved result did not match the approved plan change. Do not retry automatically; check Control Block.'},503);
  try{
   const verified=await readCurrent(sql);
   if(!equal(verified.revision,saved.revision)||verified.raw!==next)return json({state:'uncertain',error:'The plan changed again or could not be verified after saving. Do not retry automatically; check Control Block.'},503);
   return json({state:'verified',verified:true,action:signed.action,stepIndex:value.stepIndex,after:value.after,stepCount:verified.steps.length,revision:verified.revision,notice:'Exact approved growth-plan change committed and read back. No journal, reflections, vision, obstacles or other fields were changed.'});
  }catch{return json({state:'uncertain',error:'The plan update was returned by the database but readback could not be verified. Do not retry automatically; check Control Block.'},503);}
 };
}

