// Bounded service reader for the explicitly requested private HQ view only.
import { sql } from '@/lib/db';
import { createControlReadHandler } from '@/lib/hqControlRead.mjs';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const GET = createControlReadHandler({sql,key:()=>process.env.HQ_REFLECTIONS_READ_KEY,directKey:()=>process.env.TELLO_CONTROL_READ_KEY});
