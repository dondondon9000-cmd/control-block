// Private model-only bridge: no journal, reflection, profile, plan or conversation
// imports. The existing Claude credential remains inside Control Block.
import { timingSafeEqual } from 'node:crypto';
import { OLD, NEW, selectTelloModel, costMicros, modelRequestOptions } from '../../../lib/tello-model-pricing.mjs';
import { sql } from '@/lib/db';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const BUDGET = 5_000_000; // lifetime trial USD micros; does not reset
const PATH = 'https://api.anthropic.com/v1/messages';
const allowed = new Set(['propose_bulk_putaway','propose_expiration','propose_add_pending','propose_remove_item','propose_save_recipe','calculate_exact','optimize_plan','optimize_route','search_public_web','mcp_read_connected','search_memory_archive']);
const response = (data,status=200)=>Response.json(data,{status,headers:{'cache-control':'no-store'}});
function authorized(req) {
 const secret=process.env.TELLO_CLAUDE_BRIDGE_KEY;
 const supplied=req.headers.get('authorization')?.replace(/^Bearer /,'')||'';
 return /^[a-f0-9]{64}$/.test(secret||'')&&/^[a-f0-9]{64}$/.test(supplied)&&timingSafeEqual(Buffer.from(secret),Buffer.from(supplied));
}
async function ledger(){
 // Separate accounting only, never access existing therapeutic records.
 await sql`CREATE TABLE IF NOT EXISTS tello_claude_trial_budget (id INTEGER PRIMARY KEY CHECK (id=1), committed_micro BIGINT NOT NULL DEFAULT 0, calls BIGINT NOT NULL DEFAULT 0, input_tokens BIGINT NOT NULL DEFAULT 0, output_tokens BIGINT NOT NULL DEFAULT 0)`;
 await sql`INSERT INTO tello_claude_trial_budget(id) VALUES (1) ON CONFLICT DO NOTHING`;
}
function validPayload(body){
 if(!body||!Array.isArray(body.messages)||!body.messages.length||body.messages.length>35||!Number.isInteger(body.max_tokens)||body.max_tokens<1||body.max_tokens>1200)return null;
 if(body.messages.some(m=>!m||!['system','user','assistant'].includes(m.role)||typeof m.content!=='string'||m.content.length>90000))return null;
 const system=body.messages.filter(m=>m.role==='system').map(m=>m.content).join('\n\n');
 const messages=body.messages.filter(m=>m.role!=='system').map(({role,content})=>({role,content}));
 if(!messages.length||messages[0].role!=='user'||messages.at(-1).role!=='user')return null;
 const model=selectTelloModel(body.model,OLD);if(!model)return null;
 const tools=body.tools||[];
 if(!Array.isArray(tools)||tools.length>8||tools.some(t=>!allowed.has(t?.name)||typeof t.description!=='string'||!t.input_schema||t.input_schema.type!=='object'))return null;
 return {model,system,messages,max_tokens:body.max_tokens,...(tools.length?{tools:tools.map(({name,description,input_schema})=>({name,description,input_schema})),tool_choice:{type:'auto',disable_parallel_tool_use:true}}:{})};
}
const providerHeaders=()=>({'x-api-key':process.env.ANTHROPIC_API_KEY,'anthropic-version':'2023-06-01','content-type':'application/json'});
export async function GET(req){
 if(!authorized(req))return response({error:'Unauthorized'},401);
 try{await ledger();const [r]=await sql`SELECT committed_micro,calls,input_tokens,output_tokens FROM tello_claude_trial_budget WHERE id=1`;return response({model:OLD,budgetMicro:BUDGET,heldMicro:Number(r.committed_micro),calls:Number(r.calls),inputTokens:Number(r.input_tokens),outputTokens:Number(r.output_tokens),configured:!!process.env.ANTHROPIC_API_KEY,supportedModels:[OLD,NEW]});}catch{return response({error:'Trial accounting unavailable'},503);}
}
export async function POST(req){
 if(!authorized(req))return response({error:'Unauthorized'},401);
 if(!process.env.ANTHROPIC_API_KEY)return response({error:'Claude trial model not configured'},503);
 let raw,payload;
 try{raw=await req.text();if(Buffer.byteLength(raw)>100000)return response({error:'Too large'},413);payload=validPayload(JSON.parse(raw));if(!payload)return response({error:'Invalid request'},400);}catch{return response({error:'Invalid request'},400);}
 try{
  await ledger();const [current]=await sql`SELECT committed_micro FROM tello_claude_trial_budget WHERE id=1`;
  if(Number(current.committed_micro)>=BUDGET)return response({error:'Claude trial budget reached'},429);
  // Token count is free and estimates input using the actual chosen model.
  const {max_tokens,tool_choice,...countBody}=payload;
  const counted=await fetch(PATH+'/count_tokens',{method:'POST',headers:providerHeaders(),body:JSON.stringify(countBody),redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!counted.ok)return response({error:'Claude token counting unavailable'},counted.status===429?429:502);
  const n=(await counted.json()).input_tokens;if(!Number.isSafeInteger(n)||n<1||n>50000)return response({error:'Input too large'},413);
  // Model-specific USD micros. Hold a conservative
  // upper bound on request size, plus overhead, until actual usage settles.
  const inputBound=Math.max(Math.ceil(n*1.2)+1024,Buffer.byteLength(JSON.stringify(payload))+4096);
  const reserve=costMicros(payload.model,inputBound,max_tokens);
  const rows=await sql`UPDATE tello_claude_trial_budget SET committed_micro=committed_micro+${reserve},calls=calls+1 WHERE id=1 AND committed_micro+${reserve} <= ${BUDGET} RETURNING committed_micro`;
  if(!rows.length)return response({error:'Claude trial budget reached'},429);
  const r=await fetch(PATH,{method:'POST',headers:providerHeaders(),body:JSON.stringify({...payload,...modelRequestOptions(payload.model)}),redirect:'error',signal:AbortSignal.timeout(40000)});
  // Retain the conservative charge on any uncertain/cancelled call, never retry.
  if(!r.ok)return response({error:'Claude request failed'},r.status===429?429:502);
  const value=await r.json();const i=value.usage?.input_tokens,o=value.usage?.output_tokens;
  if(!Number.isSafeInteger(i)||i<0||!Number.isSafeInteger(o)||o<0||!Array.isArray(value.content))return response({error:'Claude returned incomplete usage'},502);
  if(value.model!==payload.model&&!String(value.model||'').startsWith(payload.model+'-'))return response({error:'Unexpected Claude model'},502);
  const actual=costMicros(payload.model,i,o,value.usage);
  await sql`UPDATE tello_claude_trial_budget SET committed_micro=committed_micro-${reserve}+${actual},input_tokens=input_tokens+${i},output_tokens=output_tokens+${o} WHERE id=1`;
  // No contents saved in Control Block and no raw provider errors exposed.
  if(!['end_turn','tool_use','stop_sequence'].includes(value.stop_reason))return response({error:'Claude reply incomplete'},502);
  return response({model:value.model,content:value.content.filter(b=>['text','tool_use'].includes(b.type)),stop_reason:value.stop_reason,usage:{input_tokens:i,output_tokens:o,cost_micro:actual}});
 }catch{return response({error:'Claude bridge unavailable. No automatic retry.'},502);}
}
