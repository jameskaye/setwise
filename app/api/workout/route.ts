import {z} from 'zod';
import {browserOwner,sameOrigin} from '@/lib/server-auth';
import {ApiError,currentRoutine,latestRoutine,saveRoutine} from '@/db/routine-store';
import {saveRoutineSchema,supersetsSchema} from '@/lib/routine';
import {buildProgramSession,programWeek,nextProgramWorkout,roundLoad} from '@/lib/rtf';
import {database,query,initialize,snapshot} from '@/db/store';
import {interpretCoach,recommend} from '@/lib/coach';
import {adaptStrength,controlledLift,isImpactExercise,variantPrescription} from '@/lib/workout-adaptation';
import {metricById,metricForVariant,derivedMetricForVariant} from '@/lib/metrics';
import type {LoggedSet} from '@/lib/model';
export const dynamic='force-dynamic';
const id=z.string().min(1).max(180), num=z.number().finite();
export const actionSchema=z.discriminatedUnion('action',[
 z.object({action:z.literal('log'),id:id,sessionId:id,variantId:id,weight:num.min(0).max(2000),reps:num.int().min(0).max(100),rir:num.int().min(0).max(3).nullable(),side:z.enum(['left','right','both']),type:z.enum(['working','warmup','backoff','drop']),painLocation:z.string().max(100),painSeverity:num.int().min(0).max(10),note:z.string().max(1000),
   // Optional measured performance for this set (e.g. best jump height in
   // inches, sprint time in seconds). Recorded as a metric attempt linked
   // to the set; formal=true marks a test rather than a training rep.
   measure:num.min(0).max(10000).optional(),timingMethod:z.enum(['hand','electronic']).optional(),formal:z.boolean().optional()}),
 // Record one athletic performance attempt (jump, sprint, shuttle, bound,
 // body weight). Baselines come only from formal test attempts; hand-timed
 // and electronic sprint times are never compared directly.
 z.object({action:z.literal('record_metric'),id:id,metricId:id,value:num.min(0).max(10000),unit:z.enum(['in','s','lb']),timingMethod:z.enum(['hand','electronic']).optional(),formal:z.boolean().optional(),side:z.enum(['left','right','both']).optional(),note:z.string().max(1000).optional(),sessionId:id.optional(),setId:id.optional()}),
 saveRoutineSchema.extend({action:z.literal('save_routine')}),
 z.object({action:z.literal('supersets'),sessionId:id,supersets:supersetsSchema,expectedSupersets:supersetsSchema}),
 z.object({action:z.literal('undo'),setId:id,sessionId:id}),
 z.object({action:z.literal('update_set'),setId:id,patch:z.object({weight:num.min(0).max(2000).optional(),reps:num.int().min(0).max(100).optional(),rir:num.int().min(0).max(3).nullable().optional(),side:z.enum(['left','right','both']).optional(),type:z.enum(['working','warmup','backoff','drop']).optional(),painLocation:z.string().max(100).optional(),painSeverity:num.int().min(0).max(10).optional(),note:z.string().max(1000).optional()}).refine(p=>Object.keys(p).length>0,'No changes supplied.')}),
 z.object({action:z.literal('delete_set'),setId:id}),
 z.object({action:z.literal('finish'),sessionId:id}),
 z.object({action:z.literal('abort'),sessionId:id}),
 z.object({action:z.literal('start'),id:id,name:z.string().trim().min(1).max(80),plan:z.array(id).min(1).max(30),workoutId:id.optional(),expectedRoutineRevision:z.number().int().min(0).optional(),variantChoices:z.record(id,id).optional()}),
 z.object({action:z.literal('session'),sessionId:id,name:z.string().trim().min(1).max(80),notes:z.string().max(4000),plan:z.array(id).min(1).max(30)}),
 z.object({action:z.literal('adapt_strength'),sessionId:id,variantIds:z.array(id).min(1).max(20)}),
 z.object({action:z.literal('swap_variant'),sessionId:id,from:id,to:id,force:z.boolean().optional()}),
 z.object({action:z.literal('coach'),id:id,sessionId:id,variantId:id,message:z.string().trim().min(1).max(2000)}),
 z.object({action:z.literal('variant'),id:id,exerciseId:z.string().max(180),baseName:z.string().trim().max(80),name:z.string().trim().min(1).max(100),equipment:z.string().trim().min(1).max(100),unilateral:z.boolean(),loadMode:z.enum(['per leg','per dumbbell','total load','machine load']),increment:num.min(.5).max(100),minReps:num.int().min(1).max(50),maxReps:num.int().min(1).max(50),defaultSets:num.int().min(1).max(10)}),
 z.object({action:z.literal('targets'),variantId:id,increment:num.min(.5).max(100),minReps:num.int().min(1).max(50),maxReps:num.int().min(1).max(50),defaultSets:num.int().min(1).max(10)}),
 z.object({action:z.literal('make_default'),workoutId:id,oldVariantId:id,newVariantId:id}),
 // Hot-patch an active session's prescriptions without touching logged sets:
 // correct a wrong weight/TM mid-workout. There is no rules-string guard
 // here: the rules JSON does not reliably re-stringify, so an
 // expectedRules comparison spuriously 409s live sessions. The write
 // matches on id/owner/status only, like the other session writes.
 z.object({action:z.literal('patch_session'),sessionId:id,
   lifts:z.array(z.object({variantId:id,
     weight:z.record(z.enum(['left','right','both']),num.min(0).max(2000)).optional(),
     trainingMax:z.record(z.enum(['left','right','both']),num.min(0).max(2000)).optional(),
     reps:num.int().min(1).max(100).optional(),maxReps:num.int().min(1).max(100).optional(),
     sets:num.int().min(1).max(30).optional(),intensity:num.min(0).max(1).optional()})
     .refine(p=>p.weight||p.trainingMax||p.reps||p.maxReps||p.sets||p.intensity,'No changes supplied.')).min(1).max(30)})
]);
class InputError extends Error{}
function reply(body:unknown,status=200){return Response.json(body,{status,headers:{'Cache-Control':'no-store, private'}});}
function errorReply(e:unknown){if(e instanceof ApiError)return reply({error:e.message},e.status);if(e instanceof InputError)return reply({error:e.message},e.message.startsWith('Sign in')?401:400);if(e instanceof z.ZodError)return reply({error:'Check your entries. Weight, reps, and target ranges must be valid numbers.'},400);console.error('Workout storage request failed',e);return reply({error:'Could not reach your saved workouts. Your entries are still here. Please retry.'},503);}
export async function GET(r:Request){try{const owner=await browserOwner(r);await initialize(owner);return reply(await snapshot(owner));}catch(e){return errorReply(e);}}
export async function POST(r:Request){try{
  const owner=await browserOwner(r);
  sameOrigin(r);
  return await performWorkout(owner,await r.json());
}catch(e){return errorReply(e);}}
export async function performWorkout(owner:string,input:unknown){try{
  const a=actionSchema.parse(input),state=await snapshot(owner),now=Date.now();
  // Reject cross-account collisions in client-supplied globally keyed IDs.
  const table=a.action==='start'?'sessions':a.action==='variant'?'variants':a.action==='coach'?'coach_messages':null;
  if(table&&'id' in a){const row=await query(`SELECT owner FROM ${table} WHERE id = ?`,a.id).first();if(row&&row.owner!==owner)throw new ApiError(409,'Identifier unavailable. Retry with a new identifier.');}
  if(a.action==='variant'&&!a.exerciseId){const row=await query('SELECT owner FROM exercises WHERE id = ?',a.id+'-base').first();if(row&&row.owner!==owner)throw new ApiError(409,'Identifier unavailable. Retry with a new identifier.');}
  const session='sessionId' in a?state.sessions.find(s=>s.id===a.sessionId):undefined;
  if(a.action==='abort'&&!session)return reply(state);
  if(a.action==='finish'&&session?.status==='finished')return reply(state);
  if(a.action==='log'&&state.sets.some(s=>s.id===a.id)){
    const existing=state.sets.find(s=>s.id===a.id)!;
    if(Object.entries(a).some(([key,value])=>key!=='action'&&existing[key as keyof LoggedSet]!==value))throw new ApiError(409,'Set ID was already used for a different set.');
    return reply(state);
  }
  if('sessionId' in a && (!session||session.status!=='active'))throw new InputError('This workout has finished. Reload or start another workout.');
  if('variantId' in a && !state.variants.some(v=>v.id===a.variantId))throw new InputError('Exercise variant not found.');
  if('plan' in a && (new Set(a.plan).size!==a.plan.length || a.plan.some(id=>!state.variants.some(v=>v.id===id))))throw new InputError('Choose valid, distinct exercises.');
  if(a.action==='log'){
    const existing=state.sets.find(s=>s.id===a.id);if(existing){if(Object.entries(a).some(([key,value])=>key!=='action'&&existing[key as keyof LoggedSet]!==value))throw new ApiError(409,'Set ID was already used for a different set.');return reply(state);}
    const v=state.variants.find(v=>v.id===a.variantId)!;
    if(!v.unilateral && a.side!=='both')throw new InputError('Select the correct side for this exercise.');
    if(!session!.plan.includes(v.id))throw new InputError('Add this exercise to your workout first.');
    if(a.painSeverity>0 && !a.painLocation.trim())throw new InputError('Choose or enter where you felt pain.');
    const before=recommend(v,session!,state.sets,a.side,a.type,now);
    if(before.status==='pause'||before.status==='complete')throw new InputError(before.reason);
    if(a.reps===0&&!before.repOut)throw new InputError('Zero reps can only be recorded on the final rep-out set.');
    if(before.program&&a.weight===0&&session!.rules.program?.lifts.find(l=>l.variantId===v.id)?.intensity)throw new InputError('Choose a positive working weight for this lift.');
    const set:LoggedSet={...a,createdAt:Math.max(now,...state.sets.filter(s=>s.sessionId===session!.id).map(s=>s.createdAt+1)),suggestedWeight:before.weight,suggestedReps:before.reps};
    const next=recommend(v,session!,[...state.sets,set],a.side,'working',now);
    // Measured performance rides along with the set: a jump height, sprint
    // time, or bound distance becomes a metric attempt linked to this set,
    // and a front squat set also records its Epley estimated 1RM.
    const metricWrites=[];
    const mapped=metricForVariant(a.variantId);
    if(a.measure!==undefined&&mapped&&a.type==='working'){
      metricWrites.push(query('INSERT OR IGNORE INTO metric_attempts (id,owner,metric_id,session_id,set_id,created_at,value,unit,timing_method,formal,side,note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',a.id+'-metric',owner,mapped.metricId,a.sessionId,a.id,set.createdAt,a.measure,mapped.unit,a.timingMethod??null,a.formal?1:0,a.side,a.note));
    }
    const derived=derivedMetricForVariant(a.variantId);
    if(derived&&a.type==='working'&&a.weight>0&&a.reps>0){
      metricWrites.push(query('INSERT OR IGNORE INTO metric_attempts (id,owner,metric_id,session_id,set_id,created_at,value,unit,timing_method,formal,side,note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',a.id+'-e1rm',owner,derived.metricId,a.sessionId,a.id,set.createdAt,derived.compute(a.weight,a.reps),derived.unit,null,0,a.side,''));
    }
    const result=await database().batch([
      query("INSERT OR IGNORE INTO sets (id,owner,session_id,variant_id,created_at,weight,reps,rir,side,type,pain_location,pain_severity,note,suggested_weight,suggested_reps) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ? AND owner = ? AND status = 'active')",a.id,owner,a.sessionId,a.variantId,set.createdAt,a.weight,a.reps,a.rir,a.side,a.type,a.painLocation,a.painSeverity,a.note,before.weight,before.reps,a.sessionId,owner),
      query('INSERT OR IGNORE INTO progressions (id,owner,session_id,set_id,variant_id,created_at,recommendation) SELECT ?,?,?,?,?,?,? WHERE changes() > 0',a.id+'-next',owner,a.sessionId,a.id,a.variantId,set.createdAt,JSON.stringify(next)),
      ...metricWrites,
    ]);
    if(!result[0].meta.changes)throw new ApiError(409,'Workout changed while saving. Reload and retry the same set.');
  } else if(a.action==='record_metric'){
    const def=metricById(a.metricId);
    if(!def)throw new InputError('Unknown performance metric.');
    if(def.unit!==a.unit)throw new InputError(`Record ${def.name} in ${def.unit}.`);
    if(a.sessionId&&!state.sessions.some(s=>s.id===a.sessionId))throw new InputError('Session not found.');
    if(a.setId&&!state.sets.some(s=>s.id===a.setId))throw new InputError('Set not found.');
    // Hand-timed sprint times are never silently compared with electronic
    // ones: the timing method is stored with every attempt and the summary
    // keeps them distinguishable.
    await query('INSERT OR IGNORE INTO metric_attempts (id,owner,metric_id,session_id,set_id,created_at,value,unit,timing_method,formal,side,note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',a.id,owner,a.metricId,a.sessionId??null,a.setId??null,now,a.value,a.unit,a.timingMethod??null,a.formal?1:0,a.side??'both',a.note??'').run();
  } else if(a.action==='undo'){
    const latest=state.sets.filter(s=>s.sessionId===a.sessionId).sort((a,b)=>b.createdAt-a.createdAt)[0];
    if(!latest||latest.id!==a.setId)throw new InputError('Only the latest set in this workout can be undone.');
    await database().batch([query('DELETE FROM progressions WHERE owner = ? AND set_id = ?',owner,a.setId),query('DELETE FROM metric_attempts WHERE owner = ? AND set_id = ?',owner,a.setId),query('DELETE FROM sets WHERE owner = ? AND id = ? AND session_id = ?',owner,a.setId,a.sessionId)]);
  } else if(a.action==='update_set'){
    // Edit any historical set. Reapplying identical values is a no-op, so
    // retries are safe. The stale progression recommendation is dropped.
    const existing=state.sets.find(s=>s.id===a.setId);
    if(!existing)throw new ApiError(404,'Set not found.');
    const v=state.variants.find(v=>v.id===existing.variantId);
    const merged={...existing,...a.patch};
    if(v&&!v.unilateral&&merged.side!=='both')throw new InputError('Select the correct side for this exercise.');
    if(merged.painSeverity>0&&!merged.painLocation.trim())throw new InputError('Choose or enter where you felt pain.');
    const changed=Object.entries(a.patch).some(([k,val])=>existing[k as keyof LoggedSet]!==val);
    if(changed){
      const cols={weight:'weight',reps:'reps',rir:'rir',side:'side',type:'type',painLocation:'pain_location',painSeverity:'pain_severity',note:'note'} as const;
      const assignments:string[]=[],values:unknown[]=[];
      for(const [k,col] of Object.entries(cols))if(k in a.patch){assignments.push(`${col} = ?`);values.push((a.patch as Record<string,unknown>)[k]);}
      const writes=[
        query(`UPDATE sets SET ${assignments.join(', ')} WHERE id = ? AND owner = ?`,...values,a.setId,owner),
        query('DELETE FROM progressions WHERE owner = ? AND set_id = ?',owner,a.setId),
      ];
      // A changed weight, reps, type or side leaves the metric attempts
      // derived from the set stale. The Epley 1RM attempt is computed from
      // weight/reps, so refresh it from the merged set — or drop it when
      // the set no longer qualifies as a working set. A measured attempt
      // (e.g. a jump height) keeps its value but follows a side change to
      // the metric for the new side.
      if(['weight','reps','type','side'].some(k=>k in a.patch)){
        const derived=derivedMetricForVariant(existing.variantId);
        if(derived){
          writes.push(query('DELETE FROM metric_attempts WHERE owner = ? AND id = ?',owner,a.setId+'-e1rm'));
          if(merged.type==='working'&&merged.weight>0&&merged.reps>0){
            writes.push(query('INSERT INTO metric_attempts (id,owner,metric_id,session_id,set_id,created_at,value,unit,timing_method,formal,side,note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',a.setId+'-e1rm',owner,derived.metricId,existing.sessionId,a.setId,existing.createdAt,derived.compute(merged.weight,merged.reps),derived.unit,null,0,merged.side,''));
          }
        }
        if('side' in a.patch){
          const measured=state.metricAttempts?.find(m=>m.id===a.setId+'-metric');
          // A measured attempt follows a side change to the metric for the
          // new side. metricForVariant is keyed by variant only, so the
          // side-specific id is resolved here: only the lateral bound is
          // side-specific (lateral-bound-left/right), and the swapped id
          // is used only when such a metric actually exists — every other
          // measured metric keeps its id.
          const base=metricForVariant(existing.variantId);
          let remapped=base;
          if(base&&merged.side!=='both'){
            const sided=metricById(base.metricId.replace(/-(left|right)$/,'-'+merged.side));
            if(sided)remapped={...base,metricId:sided.id};
          }
          writes.push(query('DELETE FROM metric_attempts WHERE owner = ? AND id = ?',owner,a.setId+'-metric'));
          if(measured&&remapped){
            writes.push(query('INSERT INTO metric_attempts (id,owner,metric_id,session_id,set_id,created_at,value,unit,timing_method,formal,side,note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',a.setId+'-metric',owner,remapped.metricId,existing.sessionId,a.setId,existing.createdAt,measured.value,remapped.unit,measured.timingMethod,measured.formal?1:0,merged.side,measured.note));
          }
        }
      }
      await database().batch(writes);
    }
  } else if(a.action==='delete_set'){
    // Idempotent: deleting an already-deleted set reports deleted:false.
    const existing=state.sets.find(s=>s.id===a.setId);
    if(existing)await database().batch([query('DELETE FROM progressions WHERE owner = ? AND set_id = ?',owner,a.setId),query('DELETE FROM metric_attempts WHERE owner = ? AND set_id = ?',owner,a.setId),query('DELETE FROM sets WHERE owner = ? AND id = ?',owner,a.setId)]);
    return reply({...await snapshot(owner),setDeleted:{id:a.setId,deleted:!!existing}});
  } else if(a.action==='abort'){
    // Lock the active session and delete its children in the same transaction.
    // A concurrent finish wins or loses the lock; completed history is never erased.
    const guard="EXISTS (SELECT 1 FROM sessions WHERE id = ? AND owner = ? AND status = 'discarding')";
    const result=await database().batch([
      query("UPDATE sessions SET status = 'discarding' WHERE id = ? AND owner = ? AND status = 'active'",a.sessionId,owner),
      query(`DELETE FROM progressions WHERE session_id = ? AND owner = ? AND ${guard}`,a.sessionId,owner,a.sessionId,owner),
      query(`DELETE FROM metric_attempts WHERE session_id = ? AND owner = ? AND ${guard}`,a.sessionId,owner,a.sessionId,owner),
      query(`DELETE FROM sets WHERE session_id = ? AND owner = ? AND ${guard}`,a.sessionId,owner,a.sessionId,owner),
      query(`DELETE FROM coach_messages WHERE session_id = ? AND owner = ? AND ${guard}`,a.sessionId,owner,a.sessionId,owner),
      query(`DELETE FROM coach_requests WHERE owner = ? AND json_extract(proposal, '$.sessionId') = ? AND ${guard}`,owner,a.sessionId,a.sessionId,owner),
      query("DELETE FROM sessions WHERE id = ? AND owner = ? AND status = 'discarding'",a.sessionId,owner),
    ]);
    if(!result[0].meta.changes)throw new ApiError(409,'Workout changed before it could be discarded. Reload to check its status.');
  } else if(a.action==='finish'){
    const rules={...session!.rules};
    if(rules.program)rules.program={...rules.program,advance:!rules.adaptation&&state.sets.some(s=>s.sessionId===a.sessionId&&s.type==='working')};
    // Write matches on id/owner/status only: the rules JSON does not always
    // re-stringify identically, so a string comparison spuriously refuses a
    // live session (same fix as supersets/swap/patch in d5dd130).
    const result=await query("UPDATE sessions SET status = ?, ended_at = ?, rules = ? WHERE id = ? AND owner = ? AND status = 'active'",'finished',now,JSON.stringify(rules),a.sessionId,owner).run();
    if(!result.meta.changes)throw new ApiError(409,'Workout changed while finishing. Reload and finish again.');
  }
  else if(a.action==='start'){
    if(state.sessions.some(s=>s.status==='active'))return reply(state);
    const saved=await latestRoutine(owner);
    if(saved&&a.expectedRoutineRevision!==undefined&&a.expectedRoutineRevision!==saved.revision)throw new ApiError(409,'Your routine changed. Reload before starting.');
    const template=saved?.routine.workouts.find(w=>w.id===a.workoutId);
    if(saved&&!template)throw new InputError('Choose a workout from your saved routine.');
    if(saved?.routine.program&&template&&programWeek(saved.routine,template.id,state.sessions)>programWeek(saved.routine,nextProgramWorkout(saved.routine,state.sessions).id,state.sessions))throw new InputError('Finish the remaining workouts in this program week first.');
    if(saved?.routine.program&&template&&programWeek(saved.routine,template.id,state.sessions)>21)throw new InputError('You completed this 21-week cycle. Set up your next cycle before starting.');
    const choices=a.variantChoices??{};
    if(!template&&Object.keys(choices).length)throw new InputError('Variation choices need a routine workout.');
    if(template)for(const [from,to] of Object.entries(choices)){
      const ex=template.exercises.find(e=>e.variantId===from);
      if(!ex)throw new InputError('Choose a variation for an exercise in this workout.');
      if(!state.variants.some(v=>v.id===to))throw new InputError('Exercise variant not found.');
      if(to!==from&&!(ex.linkedVariants??[]).includes(to))throw new InputError(`"${state.variants.find(v=>v.id===to)!.name}" is not a linked variation of "${state.variants.find(v=>v.id===from)!.name}".`);
    }
    const program=template&&saved?buildProgramSession(saved.routine,template.id,state,choices):undefined;
    // Supersets and contrast are keyed by variant: remap them through the
    // same variant choices as the plan, or a session started on a linked
    // variation keeps rules naming a variant that is not in the workout
    // (supersetFor then never matches and auto-switch/contrast never engage).
    const remapId=(id:string)=>choices[id]??id;
    const supersets=template?.supersets?.map(pair=>pair.map(remapId) as [string,string]);
    const contrast=template?.contrast?{...template.contrast,pair:template.contrast.pair.map(remapId) as [string,string]}:undefined;
    const rules={...(template?.timeLimitMinutes?{deadline:now+template.timeLimitMinutes*60000}:{}),...(program?{program}:{}),...(supersets?{supersets}:{}),...(contrast?{contrast}:{})};
    const context=template?[template.notes,saved!.routine.notes,...saved!.routine.constraints].filter(Boolean).join('\n'):'';
    await query('INSERT OR IGNORE INTO sessions (id,owner,name,started_at,ended_at,status,notes,plan,rules,prescriptions,routine_revision) VALUES (?,?,?,?,?,?,?,?,?,?,?)',a.id,owner,template?.name??a.name,now,null,'active',context,JSON.stringify(template?template.exercises.map(e=>choices[e.variantId]??e.variantId):a.plan),JSON.stringify(rules),JSON.stringify(template?template.exercises.map(e=>({...e,variantId:choices[e.variantId]??e.variantId})):[]),saved?.revision??null).run();
  } else if(a.action==='supersets'){
    if(a.supersets.flat().some(id=>!session!.plan.includes(id)))throw new InputError('Choose exercises in this workout.');
    if(JSON.stringify(session!.rules.supersets??[])===JSON.stringify(a.supersets))return reply(state);
    if(JSON.stringify(session!.rules.supersets??[])!==JSON.stringify(a.expectedSupersets))throw new ApiError(409,'Superset pairings changed. Reload before saving.');
    const rules={...session!.rules,supersets:a.supersets};
    // Unpairing a contrast pair must clear the contrast too, or its rest
    // timer keeps firing for a pairing that no longer exists.
    if(rules.contrast&&!a.supersets.some(pair=>pair.includes(rules.contrast!.pair[0])&&pair.includes(rules.contrast!.pair[1])))delete rules.contrast;
    // Write matches on id/owner/status only: the rules JSON does not always
    // re-stringify identically, so a string comparison spuriously refuses a
    // live session. Stale pairings are still rejected by the expectedSupersets
    // check above.
    const result=await query("UPDATE sessions SET rules = ? WHERE id = ? AND owner = ? AND status = 'active'",JSON.stringify(rules),session!.id,owner).run();
    if(!result.meta.changes)throw new ApiError(409,'Workout changed. Reload before saving pairings.');
    // Persist the pairing to the routine template so future sessions of this
    // workout start with it (sessions inherit template.supersets at start).
    // A failure here is surfaced, not swallowed: the session pairing is
    // saved but future sessions will not inherit it until the template is
    // updated, so the client must warn and let the user retry.
    const workoutId=session!.rules.program?.workoutId;
    if(workoutId){
      try{
        const {revision,routine}=await currentRoutine(owner,state);
        const workout=routine.workouts.find(w=>w.id===workoutId);
        if(workout&&JSON.stringify(workout.supersets??[])!==JSON.stringify(a.supersets)){
          workout.supersets=a.supersets;
          if(workout.contrast&&!a.supersets.some(pair=>pair.includes(workout.contrast!.pair[0])&&pair.includes(workout.contrast!.pair[1])))delete workout.contrast;
          await saveRoutine(owner,{requestId:`supersets-${workoutId}-${now}`,expectedRevision:revision,
            reason:`Superset pairing saved for ${workoutId}`,routine},state);
        }
      }catch(e){
        if(e instanceof ApiError)throw new ApiError(e.status,`Superset pairing saved for this workout, but the routine template could not be updated: ${e.message} Reload and save the pairing again to update future sessions.`);
        throw e;
      }
    }
  } else if(a.action==='save_routine'){
    const {action,...input}=a;await saveRoutine(owner,input,state);
  } else if(a.action==='session'){
    if(session!.rules.program){
      // Programmed workouts keep their lineup, but the lifter may reorder it:
      // a permutation of the same exercises is safe (lifts are keyed by
      // variant, not position), while adding or removing exercises is not.
      const sameSet=a.plan.length===session!.plan.length&&a.plan.every(id=>session!.plan.includes(id));
      if(!sameSet)throw new InputError('Keep the programmed lineup for this workout. Update the saved routine for future sessions.');
    }
    await query('UPDATE sessions SET name = ?, notes = ?, plan = ? WHERE id = ? AND owner = ?',a.name,a.notes,JSON.stringify(a.plan),a.sessionId,owner).run();}
  else if(a.action==='adapt_strength'){
    const active=session!;
    if(!active.rules.program)throw new InputError('Start a programmed workout first.');
    if(active.rules.adaptation)throw new InputError('This workout is already in low-impact mode.');
    if(new Set(a.variantIds).size!==a.variantIds.length)throw new InputError('Choose distinct exercises.');
    const routine=await latestRoutine(owner);
    const eligible=a.variantIds.map(id=>state.variants.find(v=>v.id===id));
    if(eligible.some(v=>!v||active.rules.skipped?.includes(v.id)||isImpactExercise(v,[
      ...active.rules.program!.lifts.filter(l=>l.variantId===v.id).map(l=>l.profile),
      ...(routine?.routine.program?.lifts??[]).filter(l=>l.variantId===v.id).map(l=>l.profile),
    ])))throw new InputError('Choose non-impact exercises that have not been skipped.');
    const {plan,prescriptions,rules}=adaptStrength(active,eligible as NonNullable<typeof eligible[number]>[],state.variants);
    const result=await query("UPDATE sessions SET plan = ?, prescriptions = ?, rules = ? WHERE id = ? AND owner = ? AND status = 'active' AND (SELECT COUNT(*) FROM sets WHERE owner = ? AND session_id = ?) = ?",
      JSON.stringify(plan),JSON.stringify(prescriptions),JSON.stringify(rules),active.id,owner,owner,active.id,state.sets.filter(s=>s.sessionId===active.id).length).run();
    if(!result.meta.changes)throw new ApiError(409,'Workout changed. Reload before adapting it.');
  }
  else if(a.action==='swap_variant'){
    // Linked choices keep their intentional shared program slot. Unrelated
    // exercises need an independent prescription, not the outgoing lift's.
    if(!session!.plan.includes(a.from))throw new InputError('That exercise is not in this workout.');
    if(session!.plan.includes(a.to))throw new InputError('That variation is already in this workout.');
    const variant=state.variants.find(v=>v.id===a.to);
    if(!variant)throw new InputError('Exercise variant not found.');
    const routine=await latestRoutine(owner);
    const template=routine?.routine.workouts.find(w=>w.id===session!.rules.program?.workoutId);
    const exercise=template?.exercises.find(e=>e.variantId===a.from||(e.linkedVariants??[]).includes(a.from));
    const group=exercise?[exercise.variantId,...(exercise.linkedVariants??[])]:[];
    const linked=a.to!==a.from&&group.includes(a.to);
    if(session!.rules.adaptation&&(session!.rules.skipped?.includes(a.from)||isImpactExercise(variant,(routine?.routine.program?.lifts??[]).filter(l=>l.variantId===a.to).map(l=>l.profile))))throw new InputError('Use an available strength exercise in low-impact mode.');
    const loggedSets=state.sets.filter(s=>s.sessionId===session!.id&&s.variantId===a.from);
    if(!a.force){
      if(loggedSets.length)throw new InputError('Sets are already logged for that exercise. Undo them or finish it as planned before swapping.');
      if(!linked)throw new InputError('That is not a linked variation of this exercise.');
    }
    const plan=session!.plan.map(v=>v===a.from?a.to:v);
    const oldPrescriptions=session!.prescriptions??[];
    const restoring=session!.rules.swappedLifts?.[a.to];
    const planned=template?.exercises.find(e=>e.variantId===a.to);
    const independent=variantPrescription(variant);
    const replacement=restoring
      ?{...(planned??independent),variantId:a.to,sets:restoring.sets,minReps:restoring.reps,maxReps:restoring.maxReps}
      :linked?{...(oldPrescriptions.find(p=>p.variantId===a.from)??independent),variantId:a.to,linkedVariants:undefined}
      :session!.rules.adaptation?{...independent,sets:Math.min(independent.sets,2),targetRir:3}:independent;
    const prescriptions=[...oldPrescriptions.filter(p=>p.variantId!==a.to).map(p=>p.variantId===a.from?replacement:p)];
    if(!prescriptions.some(p=>p.variantId===a.to))prescriptions.push(replacement);
    const rules={...session!.rules};
    if(rules.skipped&&linked)rules.skipped=rules.skipped.map(v=>v===a.from?a.to:v);
    if(rules.supersets)rules.supersets=linked?rules.supersets.map(pair=>pair.map(v=>v===a.from?a.to:v) as [string,string]):rules.supersets.filter(pair=>!pair.includes(a.from));
    // Contrast is keyed by variant too: remap the pair through the swap or
    // the timer keeps pointing at the swapped-out exercise and never fires
    // for the swapped-in one. Rest is per pair position, so it carries over.
    if(rules.contrast?.pair.includes(a.from)){
      if(linked)rules.contrast={...rules.contrast,pair:rules.contrast.pair.map(v=>v===a.from?a.to:v) as [string,string]};
      else delete rules.contrast;
    }
    if(rules.program){
      // The lift being swapped out carries the progression earned on its
      // variant — the bumps from earlier sessions, already folded into this
      // session's prescription. Stash it so a swap back restores it
      // verbatim instead of re-deriving the load/TM from finished-session
      // history, which drops the earned bumps (an accessory at 85 after an
      // 80→85 bump re-seeds at 80; an athletic TM 205 re-anchors at 176).
      const outgoing=rules.program.lifts.find(l=>l.variantId===a.from);
      const incomingStash=rules.swappedLifts?.[a.to];
      const mapped=rules.program.lifts.map(l=>{
      if(l.variantId!==a.from)return l;
      // Swap-back: this variant was performed earlier in this session and
      // its prescription was stashed when it was swapped out. Restore it
      // verbatim — it already carries the earned progression. Copy the
      // per-side records so the live lift never aliases the stash.
      if(incomingStash)return {...incomingStash,weight:{...incomingStash.weight},trainingMax:{...incomingStash.trainingMax}};
      // Copy the per-side records: calibration below mutates weight /
      // trainingMax in place, and a shallow spread would alias the
      // outgoing lift's records — corrupting the stash with the new
      // variant's seed (the stashed 85 lb became the Smith row's 110).
      const swapped=linked?{...l,variantId:a.to,weight:{...l.weight},trainingMax:{...l.trainingMax}}
        :{...controlledLift(variant,replacement),substitute:true};
      // A swap must calibrate from the new variant's own history, not inherit
      // the replaced exercise's load — both for a forced swap to a different
      // exercise (e.g. swapping an RDL in over a leg extension kept the
      // extension's 40 lb instead of the RDL's own 75 lb) and for a linked
      // accessory/controlled swap, where the linked variant's raw load is not
      // comparable across variants (Smith bench total load vs DB bench per
      // dumbbell: swapping DB bench at 75 to Smith bench would keep 75, or
      // Smith at 210 to DB bench would keep 210). Main/auxiliary/athletic
      // linked swaps keep the shared-TM behaviour: their loads convert
      // through the TM ratio. With no history for the new variant, seed from
      // its own startingWeight rather than the replaced variant's load.
      const calibrate=(a.force&&!linked)||(linked&&(l.profile==='accessory'||l.profile==='controlled'));
      if(calibrate&&!rules.adaptation){
        const prior=state.sessions.filter(s=>s.status==='finished')
          .sort((x,y)=>y.startedAt-x.startedAt)
          .find(s=>state.sets.some(set=>set.sessionId===s.id&&set.variantId===a.to&&set.type==='working'));
        if(prior){
          const work=state.sets.filter(set=>set.sessionId===prior.id&&set.variantId===a.to&&set.type==='working');
          // Use the variant's most recent working weight regardless of which
          // side it was logged on: history may be 'both' while the lift is
          // unilateral (or vice versa), and the per-side lookup above left
          // left/right at the replaced exercise's load (40 instead of 245).
          const lastBySide=(side:'left'|'right'|'both')=>work.filter(s=>s.side===side).sort((x,y)=>y.createdAt-x.createdAt)[0];
          const fallback=work.sort((x,y)=>y.createdAt-x.createdAt)[0];
          for(const side of ['left','right','both'] as const){
            const set=lastBySide(side)??fallback;
            if(set&&swapped.weight)swapped.weight[side]=set.weight;
          }
          if(swapped.intensity){
            const best=work.reduce((m,s)=>s.reps>m.reps?s:m,work[0]);
            if(best){
              // Re-anchor from actual performance via Epley, exactly as
              // liftOutcome does: no division by intensity. The first-session
              // weight is a guess at this intensity, so dividing by it
              // inflates the max (e.g. 100x5 at 0.8 would give 146, not 117).
              const tm=best.weight*(1+best.reps/30);
              for(const side of ['left','right','both'] as const){
                if(swapped.trainingMax)swapped.trainingMax[side]=tm;
              }
            }
          }
        }else{
          const cfg=routine?.routine.program?.lifts.find(x=>x.workoutId===session!.rules.program?.workoutId&&x.variantId===a.to);
          const newV=state.variants.find(v=>v.id===a.to);
          const oldV=state.variants.find(v=>v.id===a.from);
          // The seed lives in the new variant's own config, in the new
          // variant's units. Set every side, as the history branch does:
          // a unilateral-to-bilateral swap would otherwise leave 'both'
          // empty and the lift unprescribed.
          const seedSides=(weight:number)=>{
            if(!swapped.weight)return;
            for(const side of ['left','right','both'] as const)swapped.weight[side]=weight;
          };
          if(cfg?.startingWeight!==undefined){
            seedSides(cfg.startingWeight);
          }else if(cfg?.trainingMaxOverride!==undefined){
            // No history and no starting weight: seed from the new variant's
            // own training-max override — at the lift's intensity when it
            // has one, else a conservative 60% of the max. Never keep the
            // replaced variant's raw load: it is expressed in a different
            // load mode (e.g. an 80 lb per-dumbbell row kept as an 80 lb
            // Smith total).
            const seed=roundLoad(cfg.trainingMaxOverride*(swapped.intensity??0.6),newV?.increment??5);
            seedSides(seed);
            if(swapped.trainingMax){
              for(const side of ['left','right','both'] as const){
                if(swapped.trainingMax[side]!==undefined)swapped.trainingMax[side]=cfg.trainingMaxOverride;
              }
            }
          }else if(oldV&&newV&&oldV.loadMode!==newV.loadMode){
            // No seed of any kind for the new variant, and the replaced
            // load is expressed in a different load mode: drop it so the
            // lifter calibrates instead of training at a meaningless
            // inherited number.
            if(swapped.weight){
              for(const side of ['left','right','both'] as const)delete swapped.weight[side];
            }
          }
        }
      }
      return swapped;
      });
      // Swapping a non-program exercise to a variant stashed earlier
      // restores its lift as a new entry: without it the variant would sit
      // in the plan with no prescription at all.
      if(incomingStash&&!mapped.some(l=>l.variantId===a.to))mapped.push({...incomingStash,weight:{...incomingStash.weight},trainingMax:{...incomingStash.trainingMax}});
      rules.program={...rules.program,lifts:mapped};
      const stashed={...(rules.swappedLifts??{})};
      // Copy the per-side records here too: the stash must be a snapshot,
      // not an alias of a lift object calibration may still mutate.
      if(outgoing)stashed[a.from]={...outgoing,weight:{...outgoing.weight},trainingMax:{...outgoing.trainingMax}};
      delete stashed[a.to];
      if(Object.keys(stashed).length)rules.swappedLifts=stashed;else delete rules.swappedLifts;
    }
    // Note: the write matches on id/owner/status only, not the plan/
    // prescriptions/rules strings — those JSON values do not always
    // re-stringify identically (e.g. after a hot patch), so a string
    // comparison spuriously refuses a live session. The guards above
    // (logged sets, linked variation) are the real safety here.
    const result=await query("UPDATE sessions SET plan = ?, prescriptions = ?, rules = ? WHERE id = ? AND owner = ? AND status = 'active'",
      JSON.stringify(plan),JSON.stringify(prescriptions),JSON.stringify(rules),session!.id,owner).run();
    if(!result.meta.changes)throw new ApiError(409,'Workout changed. Reload before swapping.');
    if(a.force&&linked&&loggedSets.length){
      // Legacy linked-slot correction only. An unrelated swap never relabels sets.
      await database().batch([
        query('UPDATE sets SET variant_id = ? WHERE owner = ? AND session_id = ? AND variant_id = ?',a.to,owner,session!.id,a.from),
        query('UPDATE progressions SET variant_id = ? WHERE owner = ? AND session_id = ? AND variant_id = ?',a.to,owner,session!.id,a.from),
      ]);
    }}
  else if(a.action==='coach'){
    if(state.messages.some(m=>m.id===a.id))return reply(state);
    const result=interpretCoach(a.message,session!.rules,state.variants,a.variantId,now);
    await database().batch([query('UPDATE sessions SET rules = ? WHERE id = ? AND owner = ?',JSON.stringify(result.rules),a.sessionId,owner),query('INSERT OR IGNORE INTO coach_messages (id,owner,session_id,created_at,message,response) VALUES (?,?,?,?,?,?)',a.id,owner,a.sessionId,now,a.message,result.response)]);
  } else if(a.action==='variant'){
    if(a.minReps>a.maxReps)throw new InputError('Minimum reps cannot exceed maximum reps.');
    if(a.exerciseId && !state.exercises.some(e=>e.id===a.exerciseId))throw new InputError('Base exercise not found.');
    if(!a.exerciseId && !a.baseName)throw new InputError('Name the base exercise.');
    const exerciseId=a.exerciseId||a.id+'-base';
    const writes=[];if(!a.exerciseId)writes.push(query('INSERT OR IGNORE INTO exercises (id,owner,name) VALUES (?,?,?)',exerciseId,owner,a.baseName));
    writes.push(query('INSERT OR IGNORE INTO variants (id,owner,exercise_id,name,equipment,unilateral,load_mode,increment,min_reps,max_reps,default_sets) VALUES (?,?,?,?,?,?,?,?,?,?,?)',a.id,owner,exerciseId,a.name,a.equipment,Number(a.unilateral),a.loadMode,a.increment,a.minReps,a.maxReps,a.defaultSets));
    await database().batch(writes);
  } else if(a.action==='targets'){
    if(a.minReps>a.maxReps)throw new InputError('Minimum reps cannot exceed maximum reps.');
    await query('UPDATE variants SET increment = ?, min_reps = ?, max_reps = ?, default_sets = ? WHERE id = ? AND owner = ?',a.increment,a.minReps,a.maxReps,a.defaultSets,a.variantId,owner).run();
  } else if(a.action==='make_default'){
    // Persist a mid-workout exercise swap as the default for future sessions:
    // replace oldVariantId with newVariantId in the workout template and move
    // the program-lift config (profile) to the new variant. The new variant
    // calibrates its own load from history; the old variant's progression
    // does not transfer.
    if(!state.variants.some(v=>v.id===a.newVariantId))throw new InputError('Exercise variant not found.');
    // Resolve the slot at write time against the live session, not the
    // lineup the client read when the swap happened. The client identifies
    // the exercise by the ids it captured at swap time, but the user may
    // have navigated to another exercise — or swapped again — since, so
    // those ids can name an exercise that never replaced this slot. The
    // active session is the authority on which exercise currently performs
    // each slot; without one, fall back to the template lookup alone.
    const live=state.sessions.find(s=>s.status==='active'&&s.rules.program?.workoutId===a.workoutId);
    const {revision,routine}=await currentRoutine(owner,state);
    const workout=routine.workouts.find(w=>w.id===a.workoutId);
    if(!workout)throw new InputError('Workout not found.');
    if(workout.exercises.some(e=>e.variantId===a.newVariantId))throw new InputError('Exercise already in this workout.');
    // The slot is the template exercise the old id names — as its primary
    // variant, or as one of its linked variants. A session started on a
    // linked choice swaps from the linked id, not the primary, so the
    // primary-only lookup missed the slot entirely.
    let slotIdx=workout.exercises.findIndex(e=>e.variantId===a.oldVariantId||(e.linkedVariants??[]).includes(a.oldVariantId));
    if(slotIdx<0&&live){
      // Or the slot currently performing the new variant in the live
      // session: the old id is stale after a second swap (A→B→C) or after
      // the template already moved on, so resolve by what the slot
      // performs now. Prescriptions are built from the template in order
      // and swaps remap them in place, so the prescription index is the
      // template index — unless the list was reordered (coach apply), in
      // which case the prescription's sets/reps still identify its slot,
      // because a swap changes only the variant id.
      const prescs=live.prescriptions??[];
      const pIdx=prescs.findIndex(p=>p.variantId===a.newVariantId);
      if(pIdx>=0){
        if(pIdx<workout.exercises.length&&prescs[pIdx].sets===workout.exercises[pIdx].sets&&prescs[pIdx].minReps===workout.exercises[pIdx].minReps&&prescs[pIdx].maxReps===workout.exercises[pIdx].maxReps&&prescs[pIdx].targetRir===workout.exercises[pIdx].targetRir)slotIdx=pIdx;
        else{
          const byTuple=workout.exercises.map((e,i)=>i).filter(i=>workout.exercises[i].sets===prescs[pIdx].sets&&workout.exercises[i].minReps===prescs[pIdx].minReps&&workout.exercises[i].maxReps===prescs[pIdx].maxReps&&workout.exercises[i].targetRir===prescs[pIdx].targetRir);
          if(byTuple.length===1)slotIdx=byTuple[0];
        }
      }
    }
    if(slotIdx<0)throw new InputError('Exercise not in this workout.');
    const ex=workout.exercises[slotIdx];
    const slotVariantId=ex.variantId,slotLinked=[...(ex.linkedVariants??[])];
    if(live?.rules.adaptation||live?.rules.program?.lifts.find(l=>l.variantId===a.newVariantId)?.substitute)throw new InputError('This is a today-only substitution. Edit the saved routine to change future sessions.');
    if(live){
      // The slot must currently perform the new variant: if the user
      // navigated to another exercise (or added one to the plan) after the
      // swap, the new id names an exercise that never replaced this slot,
      // and saving it would silently overwrite the wrong default.
      const prescs=live.prescriptions??[];
      let performing:string|undefined=prescs[slotIdx]?.variantId;
      if(performing!==undefined&&(prescs[slotIdx].sets!==ex.sets||prescs[slotIdx].minReps!==ex.minReps||prescs[slotIdx].maxReps!==ex.maxReps||prescs[slotIdx].targetRir!==ex.targetRir)){
        const byTuple=prescs.filter(p=>p.sets===ex.sets&&p.minReps===ex.minReps&&p.maxReps===ex.maxReps&&p.targetRir===ex.targetRir);
        performing=byTuple.length===1?byTuple[0].variantId:undefined;
      }
      if(performing===undefined)throw new InputError('Could not confirm the swap is still active. Reload and swap the exercise in again before saving it as the default.');
      if(performing!==a.newVariantId)throw new InputError('That exercise is no longer the swapped-in exercise for this slot. Swap it in again before saving it as the default.');
    }
    ex.variantId=a.newVariantId;delete (ex as any).linkedVariants;
    // Remap supersets and contrast through the slot's template id, not the
    // client's old id: a pairing names the slot's primary variant, which
    // the old id need not be (linked variant). The schema requires every
    // superset member to be an exercise in the workout, so leaving the old
    // id behind rejects the whole save with a generic 400.
    if(workout.supersets)workout.supersets=workout.supersets.map(pair=>pair.map(id=>id===slotVariantId?a.newVariantId:id) as [string,string]);
    if(workout.contrast)workout.contrast={...workout.contrast,pair:workout.contrast.pair.map(id=>id===slotVariantId?a.newVariantId:id) as [string,string]};
    if(routine.program){
      // The slot's config is the primary's, or the old variant's when the
      // slot was performed as a linked choice and only it carries a config.
      // Drop every config in the slot's group (primary + linked + old) so
      // none is orphaned once the slot is renamed — an orphaned config
      // rejects the whole save.
      const groupIds=new Set([slotVariantId,...slotLinked,a.oldVariantId]);
      const carried=routine.program.lifts.find(l=>l.workoutId===a.workoutId&&l.variantId===slotVariantId)
        ??routine.program.lifts.find(l=>l.workoutId===a.workoutId&&l.variantId===a.oldVariantId);
      routine.program.lifts=routine.program.lifts.filter(l=>!(l.workoutId===a.workoutId&&groupIds.has(l.variantId)));
      if(carried&&!routine.program.lifts.some(l=>l.workoutId===a.workoutId&&l.variantId===a.newVariantId)){
        // Carry the seed forward so the next session has a starting load:
        // startingWeight, trainingMaxOverride and loadOverride are seeds,
        // not earned progression (the old trainingMax does not transfer).
        // They are expressed in the carried config's variant's load units,
        // so they only carry when both variants share a load mode — a
        // per-dumbbell seed must never become a total-load seed.
        const seedV=state.variants.find(v=>v.id===carried.variantId);
        const newV=state.variants.find(v=>v.id===a.newVariantId);
        const sameLoadMode=!!seedV&&!!newV&&seedV.loadMode===newV.loadMode;
        routine.program.lifts.push({workoutId:a.workoutId,variantId:a.newVariantId,profile:carried.profile,
          ...(carried.intensity!==undefined?{intensity:carried.intensity}:{}),
          ...(sameLoadMode&&carried.startingWeight!==undefined?{startingWeight:carried.startingWeight}:{}),
          ...(sameLoadMode&&carried.trainingMaxOverride!==undefined?{trainingMaxOverride:carried.trainingMaxOverride}:{}),
          ...(sameLoadMode&&carried.loadOverride!==undefined?{loadOverride:carried.loadOverride}:{})});
      }
    }
    await saveRoutine(owner,{requestId:`make-default-${a.workoutId}-${now}`,expectedRevision:revision,
      reason:`Default ${a.workoutId} exercise changed from ${a.oldVariantId} to ${a.newVariantId}`,routine},state);
  } else if(a.action==='patch_session'){
    // Hot-patch an active session's prescriptions. Only rules.program.lifts
    // change; logged sets, plan order, supersets and everything else are
    // untouched, so work already done in the session is preserved.
    if(session!.status!=='active')throw new InputError('Workout is not active.');
    const lifts=session!.rules.program?.lifts;
    if(!lifts)throw new InputError('This workout has no program prescriptions to patch.');
    for(const p of a.lifts){
      if(!session!.plan.includes(p.variantId))throw new InputError(`Exercise ${p.variantId} is not in this workout.`);
      if(!lifts.some(l=>l.variantId===p.variantId))throw new InputError(`Exercise ${p.variantId} has no prescription to patch.`);
    }
    const patched={...session!.rules,program:{...session!.rules.program!,lifts:lifts.map(l=>{
      const p=a.lifts.find(x=>x.variantId===l.variantId);
      if(!p)return l;
      const out={...l};
      if(p.reps!==undefined)out.reps=p.reps;
      if(p.maxReps!==undefined)out.maxReps=p.maxReps;
      if(p.sets!==undefined)out.sets=p.sets;
      if(p.intensity!==undefined)out.intensity=p.intensity;
      if(p.weight)out.weight={...l.weight,...p.weight};
      if(p.trainingMax){
        out.trainingMax={...l.trainingMax,...p.trainingMax};
        // A corrected TM re-derives the working weight at the lift's intensity.
        if(out.intensity!==undefined&&out.intensity!==null&&out.weight){
          const v=state.variants.find(v=>v.id===l.variantId);
          for(const side of Object.keys(p.trainingMax) as ('left'|'right'|'both')[]){
            if(out.trainingMax[side]!==undefined)out.weight[side]=roundLoad(out.trainingMax[side]!*out.intensity,v?.increment??5);
          }
        }
      }
      return out;
    })}};
    // Note: the write matches on id/owner/status only, not the rules string:
    // the rules JSON round-trips through the DB with a serialization that
    // does not always re-stringify identically (e.g. after a swap adds a
    // field), so a rules-string WHERE — or an expectedRules comparison —
    // would spuriously refuse live sessions. There is no optimistic
    // concurrency check on this patch; the caller re-reads the session.
    const result=await query("UPDATE sessions SET rules = ? WHERE id = ? AND owner = ? AND status = 'active'",JSON.stringify(patched),session!.id,owner).run();
    if(!result.meta.changes)throw new ApiError(409,'Workout changed. Reload before patching.');
  }
  return reply(await snapshot(owner));
}catch(e){return errorReply(e);}}
