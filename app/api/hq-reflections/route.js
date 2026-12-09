import { timingSafeEqual } from 'node:crypto';
import { sql } from '@/lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const fields = ['mainEmotions','mainEvents','recurringPatterns','handledWell','workOn','nextSteps','longTermPatterns','goalProgress','blindSpots','planGapNotes'];
const headers = {'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
const json = (data,status=200) => Response.json(data,{status,headers});

function authorized(req) {
  const key=process.env.HQ_REFLECTIONS_READ_KEY||'';
  const match=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.get('authorization')||'');
  return /^[a-f0-9]{64}$/.test(key)&&!!match&&timingSafeEqual(Buffer.from(match[1]),Buffer.from(key));
}

function summary(row, kind) {
  if(!row)return null;
  const content=JSON.parse(row.content);
  const fieldsForKind=kind==='weekly'?fields.slice(0,6):fields;
  const sections=Object.fromEntries(fieldsForKind.flatMap(key=>{
    const items=Array.isArray(content?.[key])?content[key].filter(i=>typeof i==='string'&&i.trim()).map(i=>i.trim().slice(0,2000)).slice(0,15):[];
    return items.length?[[key,items]]:[];
  }));
  const period=kind==='weekly'?row.week_start:String(row.year)+'-'+String(row.month).padStart(2,'0');
  if (!/^[0-9]{4}-[0-9]{2}(?:-[0-9]{2})?$/.test(period)) throw Error('Invalid period');
  return {period,endedOn:kind==='weekly'?row.week_end:null,generatedAt:row.created_at,sections};
}

export async function GET(req) {
  if(!authorized(req))return json({error:'Unauthorized'},401);
  try{
    const [weekly,monthly]=await Promise.all([
      sql`SELECT week_start, week_end, created_at, content FROM weekly_reflections ORDER BY week_start DESC LIMIT 1`,
      sql`SELECT year, month, created_at, content FROM monthly_reflections ORDER BY year DESC, month DESC LIMIT 1`
    ]);
    return json({weekly:summary(weekly[0],'weekly'),monthly:summary(monthly[0],'monthly')});
  }catch(e){if(e?.code==='42P01')return json({weekly:null,monthly:null});return json({error:'Could not load saved reflections'},503);}
}