import type {LoggedSet, Recommendation, Session, Side, Snapshot, Variant} from './model';
import type {Routine} from './routine';
import {coversSide} from './set-sides';

// Transcribed from the supplied SBS Setup rows 4 and 9. Deload overrides are
// in the workout sheets (4x!AS5:AU5, CP5:CR5, EM5:EO5), not Setup's rep lookup.
export const RTF_MAIN = [
  [.7,5,10],[.75,4,8],[.8,3,6],[.725,5,9],[.775,4,7],[.825,3,5],[.6,5,0],
  [.75,4,8],[.8,3,6],[.85,2,4],[.775,4,7],[.825,3,5],[.875,2,3],[.6,5,0],
  [.8,3,6],[.85,2,4],[.9,1,2],[.85,2,4],[.9,1,2],[.95,1,1],[.6,5,0],
] as const;
export const RTF_AUXILIARY = [
  [.6,7,14],[.65,6,12],[.7,5,10],[.625,7,13],[.675,6,11],[.725,5,9],[.5,5,0],
  [.65,6,12],[.7,5,10],[.75,4,8],[.675,6,11],[.725,5,9],[.775,4,7],[.5,5,0],
  [.7,5,10],[.75,4,8],[.8,3,6],[.75,4,8],[.8,3,6],[.85,2,4],[.5,5,0],
] as const;
export function rtfAdjustment(reps:number,target:number){
  const delta=reps-target;
  return delta<=-2?-.05:delta===-1?-.02:delta===0?0:delta>=5?.03:delta*.005;
}
export const isDeload=(week:number)=>week%7===0;
export const roundLoad=(load:number,step:number)=>Math.round((load+1e-9)/step)*step;
export interface ProgramLift {
  modified?:boolean;variantId:string; profile:'main'|'auxiliary'|'accessory'|'controlled';
  sets:number; reps:number; maxReps:number; repOutTarget:number|null;
  intensity:number|null; trainingMax:Partial<Record<Side,number>>;
  weight:Partial<Record<Side,number>>; increment:number; isDeload?:boolean;
}
export interface ProgramSession {id:string;workoutId:string;week:number;advance?:boolean;lifts:ProgramLift[];}
export function programWeek(routine:Routine,workoutId:string,sessions:Session[]){
  if(!routine.program)return 1;
  const done=sessions.filter(s=>s.status==='finished'&&s.rules.program?.id===routine.program!.id&&s.rules.program.workoutId===workoutId&&s.rules.program.advance);
  return Math.max(0,...done.map(s=>s.rules.program!.week))+1;
}
export function nextProgramWorkout(routine:Routine,sessions:Session[]){
  return routine.workouts.slice().sort((a,b)=>programWeek(routine,a.id,sessions)-programWeek(routine,b.id,sessions))[0];
}
function workingSets(session:Session,variantId:string,side:Side,sets:LoggedSet[]){
  return sets.filter(s=>s.sessionId===session.id&&s.variantId===variantId&&coversSide(s,side)&&s.type==='working').sort((a,b)=>a.createdAt-b.createdAt||a.id.localeCompare(b.id));
}
// Accessories and controlled lifts progress on load, not training max: reach
// the last-set rep-out target on a complete, unmodified, pain-free session
// and the next session rises one equipment increment. Anything else holds.
function accessoryOutcome(session:Session,lift:ProgramLift,side:Side,sets:LoggedSet[]){
  const work=workingSets(session,lift.variantId,side,sets);
  const load=work[0]?.weight??lift.weight[side];
  const valid=!lift.modified&&work.length===lift.sets&&load!==undefined&&work.every(s=>s.weight===load&&s.painSeverity===0)
    &&work.slice(0,-1).every(s=>s.reps>=lift.reps)&&!session.rules.easy&&!session.rules.skipped?.includes(lift.variantId)
    &&session.rules.maxSets===undefined&&session.rules.minReps===undefined&&session.rules.maxReps===undefined;
  const reached=valid&&lift.repOutTarget!==null&&work.at(-1)!.reps>=lift.repOutTarget;
  const bump=reached?lift.increment:0;
  return {trainingMax:undefined,adjustment:bump,valid,load:load===undefined?undefined:load+bump,
    reason:!valid?'Incomplete, changed-load, modified, or painful work: load held.'
      :lift.repOutTarget===null?'No rep-out adjustment.'
      :reached?`Final set ${work.at(-1)!.reps} reached ${lift.repOutTarget}: load +${bump} next session.`
      :`Final set ${work.at(-1)!.reps} / ${lift.repOutTarget}: target not reached, load held.`};
}
export function liftOutcome(session:Session,lift:ProgramLift,side:Side,sets:LoggedSet[]){
  if(lift.profile==='accessory'||lift.profile==='controlled')return accessoryOutcome(session,lift,side,sets);
  const work=workingSets(session,lift.variantId,side,sets);
  const prescribed=lift.weight[side];
  const actual=work[0]?.weight;
  const consistent=work.length>0&&work.every(s=>s.weight===actual);
  const complete=work.length===lift.sets;
  const clean=!lift.modified&&!session.rules.easy&&!session.rules.skipped?.includes(lift.variantId)
    &&session.rules.maxSets===undefined&&session.rules.minReps===undefined&&session.rules.maxReps===undefined
    &&work.every(s=>s.painSeverity===0);
  // Every working set at one load is a clean read. Re-anchor the training max
  // from actual performance (Epley estimate from the best set) when that load
  // differs from prescribed: up when heavier, down when lighter with every
  // set missing the rep target (clear evidence the max is too high). Mixed
  // loads, or lighter loads with reps hit, still hold.
  const adapted=consistent&&prescribed!==undefined&&actual!==undefined&&actual>prescribed;
  const underloaded=consistent&&complete&&clean&&!lift.isDeload
    &&prescribed!==undefined&&actual!==undefined&&actual<prescribed
    &&work.every(s=>s.reps<lift.reps);
  const load=adapted?actual:(prescribed??actual);
  let tm:number|undefined;
  let reanchored: 'up'|'down'|null=null;
  if((adapted||underloaded)&&lift.intensity&&actual!==undefined){
    const reps=Math.max(...work.map(s=>s.reps));
    tm=actual*(1+reps/30);
    reanchored=adapted?'up':'down';
  }else if(lift.trainingMax[side]!==undefined){
    tm=lift.trainingMax[side];
  }else if(actual!==undefined&&work.length>0){
    // No training max yet (calibration session): estimate from best-set
    // performance via Epley, not load/intensity. The first-session weight is
    // a guess, not a prescribed set at this intensity — dividing it by the
    // intensity inflates the max (e.g. 165/0.75 = 220 from a 165x5).
    const reps=Math.max(...work.map(s=>s.reps));
    tm=actual*(1+reps/30);
  }
  // Double progression: all working sets must hit the rep target. Clear every
  // set on a complete, unmodified, pain-free, non-deload session → +1
  // equipment increment on the training max. Anything else holds.
  const valid=clean&&consistent&&complete&&load!==undefined
    &&work.every(s=>s.reps>=lift.reps)
    &&(adapted||prescribed===undefined||actual===prescribed);
  const progression=valid&&!lift.isDeload?lift.increment:0;
  const newTm=tm===undefined?undefined:tm+progression;
  return {trainingMax:newTm,adjustment:progression,valid,load,
    reason:reanchored==='down'?`All sets at ${actual} (lighter than prescribed ${prescribed}) with reps short of the ${lift.reps} target: training max re-anchored down from actual performance.`
      :!valid?'Incomplete, changed-load, modified, or painful work: training max held.'
      :adapted?`All sets at ${actual} (heavier than prescribed ${prescribed}): training max re-anchored from the actual load${progression!==0?`; double-progression +${progression}`:''}.`
      :lift.isDeload?'Deload week: training max held.'
      :progression!==0?`All ${work.length} sets hit ${lift.reps} reps: training max +${progression}.`:'Not all sets hit the rep target: training max held.'};
}
export function buildProgramSession(routine:Routine,workoutId:string,state:Snapshot,variantChoices:Record<string,string>={}):ProgramSession|undefined {
  if(!routine.program)return;
  const template=routine.workouts.find(w=>w.id===workoutId)!;
  const week=programWeek(routine,workoutId,state.sessions);
  if(week>21)throw new Error('This workout has completed all 21 weeks. Set up a new cycle before continuing.');
  // A lift that appears in multiple workouts (e.g. the Smith squat in Lower A
  // and Lower B) shares one progression chain: the most recent performance of
  // any linked variation in ANY workout of the program drives the next load.
  // A per-workout lookup left Lower B stuck on its Nov 9 TM while Lower A had
  // already moved the same lift to 155.
  const priorFor=(group:string[])=>{
    // Sessions are stored chronologically, so walk newest-first. A lift
    // counts as present when it is in the session's program lifts — a
    // skipped lift with no logged sets still carries its training max
    // forward (liftOutcome holds it), so requiring working sets would
    // drop it back to the routine seed.
    const finished=[...state.sessions].reverse().filter(s=>s.status==='finished'&&s.rules.program?.id===routine.program!.id&&s.rules.program.advance);
    return finished.find(s=>(s.rules.program?.lifts??[]).some(l=>group.includes(l.variantId)));
  };
  for(const from of Object.keys(variantChoices))if(!template.exercises.some(e=>e.variantId===from))throw new Error(`"${from}" is not an exercise in this workout.`);
  const lifts=template.exercises.map(p=>{
    // Linked variants form one progression slot: any linked variation can be
    // performed in a given week, and its performance drives the shared chain.
    // Each variation keeps its own strength level, expressed as a ratio of the
    // primary's training max, so a bump earned by one variation moves the
    // others proportionally instead of forcing them all to one number.
    const group=[p.variantId,...(p.linkedVariants??[])];
    const chosenId=variantChoices[p.variantId]??p.variantId;
    if(!group.includes(chosenId))throw new Error(`"${chosenId}" is not a linked variation of "${p.variantId}".`);
    const v=state.variants.find(v=>v.id===chosenId);
    if(!v)throw new Error(`Unknown exercise variant: "${chosenId}".`);
    const slotConfigs=routine.program!.lifts.filter(l=>l.workoutId===workoutId&&group.includes(l.variantId));
    const config=slotConfigs.find(l=>l.variantId===p.variantId)??slotConfigs[0];
    const profile=config?.profile??'accessory';
    // A variation's seed training max: its own override (floor) or its own
    // training max, else the slot's base. Overrides never leak across
    // variations — each variation is floored only by its own override.
    const seedOf=(vid:string)=>{
      const c=slotConfigs.find(l=>l.variantId===vid);
      return c?.trainingMaxOverride??c?.trainingMax??config?.trainingMax;
    };
    const ratioOf=(vid:string)=>{
      const s=seedOf(vid),ref=seedOf(p.variantId);
      return s!==undefined&&ref!==undefined&&ref!==0?s/ref:1;
    };
    const rtf=profile==='main'||profile==='auxiliary';
    // Accessories and controlled lifts share rep-range progression: work sets
    // at the bottom of the range, last set rep-out at the top, +1 increment
    // when the target is reached on a clean session.
    const repProgression=profile==='accessory'||profile==='controlled';
    const schedule=(profile==='main'?RTF_MAIN:RTF_AUXILIARY)[week-1];
    const lift:ProgramLift={variantId:v.id,profile,sets:rtf?p.sets:isDeload(week)?Math.max(1,Math.ceil(p.sets/2)):p.sets,
      reps:rtf?(isDeload(week)?schedule[1]:schedule[2]):p.minReps,maxReps:rtf?(isDeload(week)?schedule[1]:schedule[2]):p.maxReps,
      // Main/auxiliary use straight sets (no rep-out); accessories and
      // controlled lifts get a last-set rep-out at the top of their range;
      // deloads keep a fixed target with no automatic increase.
      repOutTarget:!rtf&&repProgression&&!isDeload(week)?p.maxReps:null,intensity:rtf?schedule[0]:null,
      trainingMax:{},weight:{},increment:v.increment,isDeload:rtf?isDeload(week):undefined};
    const prior=priorFor(group);
    const old=prior?.rules.program?.lifts.find(l=>group.includes(l.variantId)&&l.profile===profile);
    for(const side of (v.unilateral?['left','right']:['both']) as Side[]){
      const outcome=old&&prior?liftOutcome(prior,old,side,state.sets):undefined;
      if(rtf){
        // Normalize the previous outcome into primary-variant units, then
        // scale to the chosen variation. A training-max override still raises
        // the floor for its own variation only; automatic adjustments (up and
        // down) are otherwise unaffected, and a bump on one variation moves
        // the others by the same proportion.
        const rP=old?ratioOf(old.variantId):1;
        const chain=outcome?.trainingMax!==undefined?outcome.trainingMax/rP:seedOf(p.variantId);
        let tm=chain!==undefined?chain*ratioOf(chosenId):undefined;
        const floor=slotConfigs.find(l=>l.variantId===chosenId)?.trainingMaxOverride;
        if(floor!==undefined)tm=tm===undefined?floor:Math.max(tm,floor);
        if(tm){lift.trainingMax[side]=tm;lift.weight[side]=roundLoad(tm*lift.intensity!,v.increment);}
      }else{
        // Accessories progress between completed sessions, never from a guessed RIR.
        // Ignore deloads when choosing their next normal working load. Linked
        // variations share the slot, so the most recent session performing any
        // of them drives the next load — in any workout of the program, so a
        // lift that appears in two workouts shares one chain.
        const prior=[...state.sessions].reverse().filter(s=>s.status==='finished'&&s.rules.program?.id===routine.program!.id&&!isDeload(s.rules.program.week)&&s.rules.program.advance)
          .find(s=>group.some(id=>workingSets(s,id,side,state.sets).length));
        const performedId=prior?group.find(id=>workingSets(prior,id,side,state.sets).length):undefined;
        const work=prior&&performedId?workingSets(prior,performedId,side,state.sets):[];
        const oldLift=prior?.rules.program?.lifts.find(l=>l.variantId===performedId);
        let load=work[0]?.weight??config?.startingWeight;
        // Rep-progression lifts use last-set rep-out progression: reach the target
        // on a clean, complete session and the load rises one equipment increment.
        if(prior&&oldLift&&repProgression){
          const outcome=liftOutcome(prior,oldLift,side,state.sets);
          if(outcome.load!==undefined)load=outcome.load;
        }
        // A load override in the saved routine raises the floor for future
        // sessions; earned progression can continue above it.
        if(repProgression&&config?.loadOverride!==undefined&&load!==undefined)load=Math.max(load,config.loadOverride);
        // Deloads cut accessory/controlled loads to 60% (matching the main-lift
        // deload intensity), not just 10%: a deload that doesn't feel light
        // isn't dissipating fatigue. Next normal session still uses the
        // pre-deload load (deloads are ignored by the prior-session filter).
        if(load!==undefined)lift.weight[side]=isDeload(week)?roundLoad(load*.6,v.increment):load;
      }
    }
    return lift;
  });
  return {id:routine.program.id,workoutId,week,lifts};
}
export function programRecommendation(v:Variant,session:Session,sets:LoggedSet[],side:Side,type:string):Recommendation|undefined{
  const program=session.rules.program,lift=program?.lifts.find(l=>l.variantId===v.id);
  if(!program||!lift)return;
  const work=workingSets(session,v.id,side,sets),count=work.length;
  const weight=work.at(-1)?.weight??lift.weight[side]??null;
  const final=lift.repOutTarget!==null&&count===lift.sets-1;
  const base={min:lift.reps,max:lift.maxReps,targetRir:0,profile:lift.profile,reps:final?lift.repOutTarget!:lift.reps,weight,status:'ready' as Recommendation['status'],label:final?'Final set · rep out':isDeload(program.week)?'Deload set':'Prescribed set',program:true,repOut:final};
  if(type==='warmup')return {...base,weight:weight===null?null:roundLoad(weight*.55,lift.increment),label:'Warmup',repOut:false,reason:'Light rehearsal. Warmups do not affect the program.'};
  if(type!=='working')return {...base,status:'pause',label:'Use working sets',reason:'Use Working for the prescribed sets; only completed working sets drive progression.'};
  if(count>=lift.sets)return {...base,status:'complete',label:'Target complete',reason:liftOutcome(session,lift,side,sets).reason};
  if(session.rules.easy)return {...base,repOut:false,weight:weight===null?null:roundLoad(weight*.9,lift.increment),reps:lift.reps,label:'Easy workout',reason:'Rep-out progression is held for this modified workout. Keep the effort comfortable.'};
  return {...base,status:weight===null?'calibrate':'ready',reason:weight===null?
    `Choose a familiar light working load. The first working set anchors this side's load; ${lift.repOutTarget===null?'build clean reps.':'the final set is your rep-out set.'}`:
    final?`Aim to match or beat ${lift.repOutTarget} clean reps. Stop when another full rep with good form is not possible. Record actual reps; RIR is not required.`:
    (lift.profile==='main'||lift.profile==='auxiliary')
      ?`Week ${program.week}: ${lift.sets} sets${v.unilateral?' per side':''} of ${lift.reps} reps at 1-2 RIR. Every set should feel hard but not maximal. Complete all ${lift.sets} sets to add ${lift.increment} lbs to your training max next week.`
      :`Week ${program.week}: ${lift.sets} sets${v.unilateral?' per side':''}, ${lift.reps}${lift.reps!==lift.maxReps?'–'+lift.maxReps:''} reps${lift.repOutTarget!==null?`, then ${lift.repOutTarget}+ on the final set`:''}. ${lift.profile==='controlled'?'Keep the tempo controlled; reaching the final-set target raises the load next session.':'Weight stays fixed within this workout.'}`};
}
