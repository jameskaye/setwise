import {z} from 'zod';
import type {Snapshot} from './model';

const field=z.string().trim().max(600);
export const coachingProfileSchema=z.object({
 goals:field,schedule:field,limitations:field,preferences:field,
}).strict();
export type CoachingProfile=z.infer<typeof coachingProfileSchema>;
export const emptyCoachingProfile:CoachingProfile={goals:'',schedule:'',limitations:'',preferences:''};

// Summarize actual work by variant and side. A few high-volume workouts
// cannot crowd every other exercise out of the model's context.
export function trainingHistory(s:Snapshot,priority:string[],now=Date.now()){
 const start=now-42*24*60*60*1000;
 const sessions=s.sessions.filter(w=>w.status==='active'||w.status==='finished')
  .filter(w=>w.startedAt>=start&&w.startedAt<=now).sort((a,b)=>b.startedAt-a.startedAt);
 const recent=new Map(sessions.map(w=>[w.id,w]));
 const sets=s.sets.filter(x=>x.type==='working'&&recent.has(x.sessionId)).sort((a,b)=>b.createdAt-a.createdAt);
 const trainedIds=new Set(sets.map(x=>x.variantId));
 const variants=[...new Set([...priority,...trainedIds])].filter(id=>trainedIds.has(id)).slice(0,16);
 return {
  periodDays:42,finishedWorkouts:sessions.filter(w=>w.status==='finished').length,
  historyIsPartial:true,notes:'Uses logged Setwise work only. Soccer and other activity are not inferred.',
  exercises:variants.flatMap(id=>{
   const v=s.variants.find(x=>x.id===id);
   if(!v)return [];
   const work=sets.filter(x=>x.variantId===id);
   const bySession=[...new Set(work.map(x=>x.sessionId))].slice(0,3);
   return [{variantId:id,name:v.name,loadConvention:v.loadMode,workingSets:work.length,
    recentWorkouts:bySession.map(sessionId=>{
     const rows=work.filter(x=>x.sessionId===sessionId);
     const best=([...rows].sort((a,b)=>b.weight-a.weight||b.reps-a.reps)).find(x=>!x.painSeverity);
     const lastBySide=['left','right','both','unknown'].flatMap(side=>{
      const last=rows.find(x=>x.side===side);
      return last?[{side,weight:last.weight,reps:last.reps,rir:last.rir}]:[];
     });
     return {date:new Date(recent.get(sessionId)!.startedAt).toISOString().slice(0,10),sets:rows.length,lastBySide,
      heaviestWithoutReportedPain:best?{side:best.side,weight:best.weight,reps:best.reps}:null,
      painReported:rows.some(x=>x.painSeverity>0)};
    }),
   }];
  }),
 };
}
