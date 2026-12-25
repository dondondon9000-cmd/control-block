// No cookies or owner information held in the browser. The HQ service
// independently authenticates the owner before relaying a scoped action.
import { sql } from '@/lib/db';
import { createControlActionHandler } from '@/lib/hqControlAction.mjs';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const POST = createControlActionHandler({sql,key:()=>process.env.HQ_CONTROL_ACTION_KEY});
