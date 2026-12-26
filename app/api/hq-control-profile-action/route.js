import {sql} from '@/lib/db';
import {createControlProfileAction} from '@/lib/hqControlProfileAction.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const POST=createControlProfileAction({sql,key:()=>process.env.HQ_CONTROL_PROFILE_ACTION_KEY,ownerId:()=>process.env.HQ_CONTROL_PROFILE_OWNER_ID,otherKeys:()=>[process.env.HQ_CONTROL_ACTION_KEY,process.env.TELLO_CONTROL_READ_KEY,process.env.TELLO_CLAUDE_BRIDGE_KEY,process.env.AUTH_SECRET,process.env.CONTROL_BLOCK_PASSCODE,process.env.CONTROL_TELLO_WORKSPACE_KEY,process.env.CONTROL_TELLO_WORKSPACE_SESSION_KEY]});