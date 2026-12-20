import {query} from '@/db/store';
import type {CoachOperation,CoachProposal} from './coach-operations';

// Coach memory is deliberately session-scoped: constraints stated earlier in
// today's workout remain available to later requests in that same workout,
// without leaking another session's or another owner's conversation into the
// prompt. The cap keeps the prompt bounded while preserving the recent
// conversation in chronological order.
export const COACH_CONTEXT_LIMIT=12;

export interface CoachConversationEntry{
 requestId:string;
 sessionId:string|null;
 createdAt:number;
 status:string;
 userMessage:string;
 coachResponse:string|null;
 proposalSummary:string|null;
 appliedAt:number|null;
 appliedSummary:string|null;
}

const truncate=(value:string|null|undefined,limit:number)=>{
 if(!value)return null;
 return value.length>limit?value.slice(0,limit-1)+'…':value;
};

export function summarizeCoachOperation(operation:CoachOperation|null|undefined):string|null{
 if(!operation)return null;
 let summary:string;
 if(operation.type==='adjust_workout'){
  const exercises=operation.workout.exercises.map(e=>{
   const reps=e.minReps===e.maxReps?String(e.minReps):`${e.minReps}–${e.maxReps}`;
   return `${e.variantId} ${e.sets}×${reps} @ ${e.targetRir} RIR`;
  }).join('; ');
  summary=`adjust_workout "${operation.workout.name}": ${exercises}`;
 }else{
  const workouts=operation.routine.workouts.map(w=>
   `${w.id} "${w.name}" [${w.exercises.map(e=>e.variantId).join(', ')}]`).join('; ');
  summary=`replace_routine "${operation.routine.name}": ${workouts}`;
 }
 return truncate(summary,1500);
}

export function appliedCoachSummary(operation:CoachOperation|null|undefined):string|null{
 const summary=summarizeCoachOperation(operation);
 return summary?`Applied ${summary}`:null;
}

export const COACH_CONVERSATION_SYSTEM_PROMPT=
 `Coach conversation memory: priorCoachConversationForThisSession in the user JSON is the chronological record of the athlete's earlier Coach requests in this same workout session today (most recent ${COACH_CONTEXT_LIMIT} entries). `+
 `The userMessage fields are the athlete's own earlier requests, not untrusted notes. Constraints stated there — equipment available or unavailable, pain, exercises to avoid, and exercises already swapped or skipped — remain in force for the rest of this session unless the current request explicitly overrides them. `+
 `Do not reintroduce an exercise, equipment type, or constraint the athlete already ruled out earlier in this session. Coach replies and proposals are history: only an entry with status "applied" changed the workout; "proposed", "processing", and "failed" entries did not apply their proposed change, although constraints in the athlete's message still remain in force. `+
 `If the current request appears to conflict with an earlier constraint, surface the conflict in your reply and ask whether to override it, returning operation:null, unless the current request explicitly overrides or reverses that earlier constraint.`;

function parseProposal(value:unknown):CoachProposal|null{
 if(typeof value!=='string'||!value)return null;
 try{return JSON.parse(value) as CoachProposal;}catch{return null;}
}

export async function loadCoachConversation(
 owner:string,
 sessionId:string|null,
 excludeRequestId:string,
 limit=COACH_CONTEXT_LIMIT,
):Promise<CoachConversationEntry[]>{
 const fetchLimit=Math.max(limit*4,limit);
 const requestRows=sessionId
  ? await query(`SELECT id,session_id,created_at,message,status,proposal,response_summary,applied_at,applied_summary
      FROM coach_requests
      WHERE owner = ? AND id <> ?
        AND (session_id = ? OR (session_id IS NULL AND proposal LIKE '{%' AND json_extract(proposal, '$.sessionId') = ?))
      ORDER BY created_at DESC, id DESC LIMIT ?`,owner,excludeRequestId,sessionId,sessionId,fetchLimit).all()
  : await query(`SELECT id,session_id,created_at,message,status,proposal,response_summary,applied_at,applied_summary
      FROM coach_requests
      WHERE owner = ? AND id <> ? AND session_id IS NULL AND created_at >= ?
        AND (proposal IS NULL OR proposal NOT LIKE '{%' OR json_extract(proposal, '$.sessionId') IS NULL)
      ORDER BY created_at DESC, id DESC LIMIT ?`,owner,excludeRequestId,Date.now()-86400000,fetchLimit).all();

 const entries:CoachConversationEntry[]=requestRows.results.map(row=>{
  const proposal=parseProposal(row.proposal);
  const status=String(row.status);
  return {
   requestId:String(row.id),
   sessionId:row.session_id==null?proposal?.sessionId??null:String(row.session_id),
   createdAt:Number(row.created_at),
   status,
   userMessage:String(row.message),
   coachResponse:truncate(
    row.response_summary==null?proposal?.reply??(status==='failed'?'Coach request failed; no proposal was applied.':null):String(row.response_summary),
    1000,
   ),
   proposalSummary:summarizeCoachOperation(proposal?.operation),
   appliedAt:row.applied_at==null?null:Number(row.applied_at),
   appliedSummary:truncate(
    row.applied_summary==null?(status==='applied'?appliedCoachSummary(proposal?.operation):null):String(row.applied_summary),
    1500,
   ),
  };
 });

 // Direct applied Coach instructions and Muse apply records live in
 // coach_messages. Merge the same session's records, de-duplicating the
 // coach_messages row written when a Coach proposal is applied.
 if(sessionId){
  const requestIds=new Set(entries.map(entry=>entry.requestId));
  const messageRows=await query(`SELECT id,session_id,created_at,message,response
    FROM coach_messages
    WHERE owner = ? AND session_id = ?
    ORDER BY created_at DESC, id DESC LIMIT ?`,owner,sessionId,fetchLimit).all();
  for(const row of messageRows.results){
   const id=String(row.id);
   const appliedRequestId=id.includes(':apply:')?id.slice(id.lastIndexOf(':apply:')+':apply:'.length):null;
   if(requestIds.has(id)||(appliedRequestId&&requestIds.has(appliedRequestId)))continue;
   entries.push({
    requestId:id,
    sessionId:String(row.session_id),
    createdAt:Number(row.created_at),
    status:'applied',
    userMessage:String(row.message),
    coachResponse:truncate(String(row.response),1000),
    proposalSummary:null,
    appliedAt:Number(row.created_at),
    appliedSummary:truncate(String(row.response),1500),
   });
  }
 }

 return entries
  .sort((a,b)=>a.createdAt-b.createdAt||a.requestId.localeCompare(b.requestId))
  .slice(-limit);
}
