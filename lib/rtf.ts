import type {LoggedSet, Recommendation, Session, Side, Snapshot, Variant} from './model';
import type {Routine} from './routine';
import {metricForVariant} from './metrics';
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
/** Intensity for athletic strength lifts on the block deload week: the
 * same 60% the SBS deload uses (RTF_MAIN deload rows) and the same 60%
 * load cut accessories already get on a deload (rev 29). Keeping the
 * configured 80-82% on a deload week is not a deload. */
export const ATHLETIC_DELOAD_INTENSITY=0.6;
/** Athletic training block week for a workout: blockWeek = programWeek -
 * startWeek + 1. With the production block (startWeek 11, deloadWeek 5)
 * the block deload lands on SBS week 15 — which is NOT an SBS deload
 * week (15 % 7 = 1), so the two calendars must be checked separately:
 * isDeload(week) alone never fires on week 15. */
export function athleticBlockWeek(routine:Routine,workoutId:string,sessions:Session[]){
  const block=routine.program?.athleticBlock;
  if(!block)return null;
  return Math.max(1,programWeek(routine,workoutId,sessions)-block.startWeek+1);
}
export function isAthleticDeload(routine:Routine,workoutId:string,sessions:Session[]){
  const block=routine.program?.athleticBlock;
  const bw=athleticBlockWeek(routine,workoutId,sessions);
  if(!block||bw===null)return false;
  return ((bw-1)%block.length)+1===block.deloadWeek;
}
/** True when the upcoming week for this workout is a deload on either
 * calendar: an SBS deload week (7/14/21) or the athletic block's deload
 * week (block week 5 = SBS week 15 in production). The Train header and
 * welcome card must use this, not isDeload(week) alone — isDeload misses
 * the block deload, so week 15 was never labelled a deload. */
export function isProgramDeloadWeek(routine:Routine,workoutId:string,sessions:Session[]){
  return isDeload(programWeek(routine,workoutId,sessions))||isAthleticDeload(routine,workoutId,sessions);
}
/** True when a built (frozen) program session is a deload on either
 * calendar: an SBS deload week, or any lift flagged isDeload. The block
 * deload flags athletic, performance, accessory and controlled lifts, so
 * the frozen lifts are the source of truth for a started/finished
 * session; main/auxiliary lifts in a block workout keep the SBS calendar
 * and are not flagged on week 15 (see buildProgramSession). */
export function isDeloadSession(program:{week:number;lifts:{isDeload?:boolean}[]}){
  return isDeload(program.week)||program.lifts.some(l=>l.isDeload);
}
export type AthleticProfile='athletic'|'plyometric'|'sprint'|'isometric';
export type ProgramProfile='main'|'auxiliary'|'accessory'|'controlled'|AthleticProfile;
export const roundLoad=(load:number,step:number)=>Math.round((load+1e-9)/step)*step;
export interface ProgramLift {
  modified?:boolean;substitute?:boolean;variantId:string; profile:ProgramProfile;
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
  // Athletic performance work never auto-progresses load or volume.
  // Plyometrics and sprints progress through measured performance (jump
  // height/distance, sprint times), never by adding reps or sets. Isometric
  // holds progress through duration, computed in buildProgramSession.
  if(lift.profile==='plyometric'||lift.profile==='sprint'){
    const work=workingSets(session,lift.variantId,side,sets);
    const complete=work.length===lift.sets;
    return {trainingMax:undefined,adjustment:0,valid:complete,load:0,
      reason:complete?'Performance work complete. Progress is measured by jump height, distance, or sprint time — not by adding volume.':'Incomplete: no automatic progression.'};
  }
  if(lift.profile==='isometric'){
    const work=workingSets(session,lift.variantId,side,sets);
    const complete=work.length===lift.sets&&work.every(s=>s.reps>=lift.reps);
    return {trainingMax:undefined,adjustment:0,valid:complete,load:0,
      reason:complete?`All sets held ${lift.reps}s: hold duration +5s next session.`:'Hold target not met: duration held.'};
  }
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
  // Athletic block position (null when this workout is not in the block).
  // Weeks 1–2 run reduced plyometric volume while tolerance is established;
  // the block deload (week 5) cuts volume ~35% AND drops athletic strength
  // intensity to 60%, with no progression — a volume-only deload at 80-82%
  // is not a deload.
  const blockWeek=athleticBlockWeek(routine,workoutId,state.sessions);
  const blockDeload=isAthleticDeload(routine,workoutId,state.sessions);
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
    const athletic=profile==='athletic';
    const performance=profile==='plyometric'||profile==='sprint';
    const isometric=profile==='isometric';
    // Accessories and controlled lifts share rep-range progression: work sets
    // at the bottom of the range, last set rep-out at the top, +1 increment
    // when the target is reached on a clean session.
    const repProgression=profile==='accessory'||profile==='controlled';
    const schedule=(profile==='main'?RTF_MAIN:RTF_AUXILIARY)[week-1];
    // Athletic lifts deload on the block calendar (week 5), not the SBS
    // calendar; strength work drops to 60% intensity and loses ~35% of its
    // sets, plyometrics lose a set, and nothing progresses that week.
    // Accessory/controlled lifts follow the block deload too when the
    // workout is in the athletic block — otherwise a block deload week
    // would leave RDLs, calf raises and rows at full volume while the
    // athletic lifts deload, and the next session would inherit the
    // deloaded (60%) load as its base. Main/auxiliary keep the SBS
    // calendar because their wave has built-in deload weeks — so on the
    // block deload (SBS week 15) they run their normal wave week
    // (main 80%, auxiliary 70%) while every other lift deloads. That is
    // deliberate: each profile follows exactly one calendar.
    const deloadWeek=athletic||performance||isometric?blockDeload:isDeload(week);
    const accDeload=blockWeek!==null?blockDeload:isDeload(week);
    const deloadSets=(n:number)=>Math.max(1,Math.ceil(n*.65));
    // A contrast pair moves together in block weeks 1-2: the reduced
    // plyometric volume caps BOTH members at 2 sets. Capping only the
    // performance member (jump) while the athletic member (squat) stayed
    // at 4 decoupled the pair — 4 squat sets against 2 jump sets.
    const inContrastPair=(template.contrast?.pair??[]).some(v=>v===p.variantId);
    const earlyBlock=blockWeek!==null&&blockWeek<=2;
    const liftSets=athletic||performance||isometric
      ?(deloadWeek?deloadSets(p.sets):(performance||(athletic&&inContrastPair))&&earlyBlock?Math.min(2,p.sets):p.sets)
      :rtf?p.sets:accDeload?Math.max(1,Math.ceil(p.sets/2)):p.sets;
    const lift:ProgramLift={variantId:v.id,profile,sets:liftSets,
      reps:rtf?(isDeload(week)?schedule[1]:schedule[2]):p.minReps,maxReps:rtf?(isDeload(week)?schedule[1]:schedule[2]):p.maxReps,
      // Main/auxiliary use straight sets (no rep-out); accessories and
      // controlled lifts get a last-set rep-out at the top of their range;
      // deloads keep a fixed target with no automatic increase. Athletic
      // strength uses a fixed intensity from the lift config, not the SBS
      // tables — except on the block deload, where it drops to the 60%
      // deload intensity — and progresses +1 increment only when every set
      // is clean at the target with good speed (see liftOutcome's RTF branch).
      repOutTarget:!rtf&&repProgression&&!accDeload?p.maxReps:null,
      intensity:rtf?schedule[0]:athletic?(blockDeload?ATHLETIC_DELOAD_INTENSITY:config?.intensity??0.8):null,
      trainingMax:{},weight:{},increment:v.increment,isDeload:athletic||performance||isometric?blockDeload:rtf?isDeload(week):accDeload};
    const prior=priorFor(group);
    const old=prior?.rules.program?.lifts.find(l=>group.includes(l.variantId)&&l.profile===profile);
    if(isometric){
      // Hold duration progresses +5s when the previous session completed
      // every set at the target hold on a clean session; otherwise it holds.
      // A deload shortens the hold instead of adding volume.
      const sides=(v.unilateral?['left','right']:['both']) as Side[];
      const completed=prior&&old&&sides.every(side=>liftOutcome(prior,old,side,state.sets).valid);
      if(completed&&old)lift.reps=Math.min(old.reps+5,60);
      if(deloadWeek)lift.reps=Math.max(10,Math.round(lift.reps*.65));
      lift.maxReps=lift.reps;
    }
    for(const side of (v.unilateral?['left','right']:['both']) as Side[]){
      const outcome=old&&prior?liftOutcome(prior,old,side,state.sets):undefined;
      if(rtf||athletic){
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
      }else if(performance||isometric){
        // Bodyweight performance work: no load, no training max. The value
        // that matters (jump height, sprint time, hold duration) is recorded
        // as a metric attempt alongside the set.
        lift.weight[side]=0;
      }else{
        // Accessories progress between completed sessions, never from a guessed RIR.
        // Ignore deloads when choosing their next normal working load. Linked
        // variations share the slot, so the most recent session performing any
        // of them drives the next load — in any workout of the program, so a
        // lift that appears in two workouts shares one chain. A session is a
        // deload either by the SBS calendar or because its lifts were built
        // with isDeload set (block deload): both are ignored, so the next
        // normal session uses the pre-deload load, not the 60% deload load.
        //
        // The load comes from the CHOSEN variant's own history first. A
        // linked variant's raw load is not comparable across variants whose
        // loads are expressed differently — Smith bench is a total load, DB
        // bench is per dumbbell — so a group-wide lookup let a Smith bench
        // session (210 lb) prescribe 210 lb per dumbbell for DB bench, whose
        // own history was 70 lb. Only when the chosen variant has never been
        // performed do we fall back to a linked variant, and then only
        // through a defined load ratio, never a raw copy. The ratio is
        // well-defined only when both variants carry a startingWeight in
        // their slot configs; otherwise the chosen variant's own
        // startingWeight is the safe seed.
        const nonDeload=(s:Session)=>s.status==='finished'&&s.rules.program?.id===routine.program!.id&&!isDeload(s.rules.program.week)&&s.rules.program.advance
          &&!group.some(id=>s.rules.program?.lifts.find(l=>l.variantId===id)?.isDeload);
        const ownPrior=[...state.sessions].reverse().filter(nonDeload)
          .find(s=>workingSets(s,chosenId,side,state.sets).length);
        const chosenCfg=slotConfigs.find(l=>l.variantId===chosenId);
        let prior=ownPrior,performedId=ownPrior?chosenId:undefined,ratio=1;
        if(!ownPrior){
          const linkedPrior=[...state.sessions].reverse().filter(nonDeload)
            .find(s=>group.some(id=>id!==chosenId&&workingSets(s,id,side,state.sets).length));
          const linkedId=linkedPrior?group.find(id=>id!==chosenId&&workingSets(linkedPrior,id,side,state.sets).length):undefined;
          const linkedCfg=linkedId?slotConfigs.find(l=>l.variantId===linkedId):undefined;
          if(linkedPrior&&linkedId&&chosenCfg?.startingWeight!==undefined&&linkedCfg?.startingWeight!==undefined&&linkedCfg.startingWeight!==0){
            prior=linkedPrior;performedId=linkedId;ratio=chosenCfg.startingWeight/linkedCfg.startingWeight;
          }
        }
        const work=prior&&performedId?workingSets(prior,performedId,side,state.sets):[];
        const oldLift=prior?.rules.program?.lifts.find(l=>l.variantId===performedId);
        let load=work[0]!==undefined?(ratio===1?work[0].weight:roundLoad(work[0].weight*ratio,v.increment)):chosenCfg?.startingWeight??config?.startingWeight;
        // Rep-progression lifts use last-set rep-out progression: reach the target
        // on a clean, complete session and the load rises one equipment increment.
        // The progression is computed in the performed variant's units, then
        // scaled through the same ratio (a no-op when the load is the chosen
        // variant's own history).
        if(prior&&oldLift&&repProgression){
          const outcome=liftOutcome(prior,oldLift,side,state.sets);
          if(outcome.load!==undefined)load=ratio===1?outcome.load:roundLoad(outcome.load*ratio,v.increment);
        }
        // A load override in the saved routine raises the floor for future
        // sessions; earned progression can continue above it.
        if(repProgression&&config?.loadOverride!==undefined&&load!==undefined)load=Math.max(load,config.loadOverride);
        // Deloads cut accessory/controlled loads to 60% (matching the main-lift
        // deload intensity), not just 10%: a deload that doesn't feel light
        // isn't dissipating fatigue. Next normal session still uses the
        // pre-deload load (deloads are ignored by the prior-session filter).
        if(load!==undefined)lift.weight[side]=accDeload?roundLoad(load*.6,v.increment):load;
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
  const bodyweight=lift.profile==='plyometric'||lift.profile==='sprint'||lift.profile==='isometric';
  const savedRir=session.prescriptions?.find(p=>p.variantId===v.id)?.targetRir;
  const targetRir=session.rules.targetRir??savedRir??(lift.substitute?2:0);
  const rirLabel=(rir:number)=>rir===3?'3+ RIR':`${rir} RIR`;
  const effortLabel=bodyweight||type!=='working'||final?undefined:
    session.rules.easy?'3+ RIR':session.rules.targetRir!==undefined?rirLabel(targetRir):
    lift.profile==='athletic'?'RPE 7–8':
    lift.substitute||(savedRir!==undefined&&savedRir>0&&(lift.profile==='controlled'||lift.profile==='accessory'))?rirLabel(targetRir):
    (lift.profile==='main'||lift.profile==='auxiliary')&&!lift.isDeload?'1–2 RIR':undefined;
  const base={min:lift.reps,max:lift.maxReps,targetRir,effortLabel,profile:lift.profile,bodyweight,measureUnit:undefined as 'in'|'s'|undefined,measureLabel:undefined as string|undefined,reps:final?lift.repOutTarget!:lift.reps,weight:bodyweight?0:weight,status:'ready' as Recommendation['status'],label:final?'Final set · rep out':lift.isDeload?'Deload set':'Prescribed set',program:true,repOut:final};
  if(type==='warmup')return {...base,weight:weight===null?null:roundLoad(weight*.55,lift.increment),label:'Warmup',repOut:false,reason:'Light rehearsal. Warmups do not affect the program.'};
  if(type!=='working')return {...base,status:'pause',label:'Use working sets',reason:'Use Working for the prescribed sets; only completed working sets drive progression.'};
  if(count>=lift.sets)return {...base,status:'complete',label:'Target complete',reason:liftOutcome(session,lift,side,sets).reason};
  if(session.rules.easy)return {...base,repOut:false,targetRir:bodyweight?0:3,effortLabel:bodyweight?undefined:'3+ RIR',weight:bodyweight?0:weight===null?null:roundLoad(weight*.9,lift.increment),reps:lift.reps,label:'Easy workout',reason:'Rep-out progression is held for this modified workout. Keep the effort comfortable.'};
  if(lift.substitute&&lift.profile==='controlled')return {...base,status:weight===null?'calibrate':'ready',
    reason:weight===null?`Choose a familiar load for this exercise at ${rirLabel(targetRir)}. The old lift’s weight does not carry over.`:
      `Use this exercise’s own rep range and aim for ${rirLabel(targetRir)}. This swap does not advance the original lift.`};
  // Athletic performance work: the reason carries the execution standard,
  // not a load target. Plyometrics and sprints are judged on measured
  // performance and landing quality; the set ends if performance drops ~10%.
  // Bodyweight strength work without a measured metric (e.g. Nordic curls)
  // uses the same no-load-progression rule with eccentric control instead.
  if(lift.profile==='plyometric'){
    const mapped=metricForVariant(v.id);
    return {...base,status:'ready',measureUnit:mapped?.unit,measureLabel:mapped?.label,reason:mapped
      ?`Bodyweight · ${lift.sets} sets of ${lift.reps} max-effort reps. Reset fully between reps and stop the set if jump height or distance drops noticeably (~10%) from your best. Record your best with the set.`
      :`Bodyweight · ${lift.sets} sets of ${lift.reps} reps. Controlled eccentric, no uncontrolled collapse; reduce assistance before adding volume. Load never increases automatically — progress by reducing assistance.`};
  }
  if(lift.profile==='sprint')return {...base,status:'ready',measureUnit:'s',measureLabel:'Time (s)',reason:`${lift.sets} max or near-max efforts. Full recovery between efforts — this is speed work, not conditioning. Record each time; hand-timed and electronic times are tracked separately.`};
  if(lift.profile==='isometric')return {...base,status:'ready',reason:`Bodyweight · ${lift.sets} sets of a ${lift.reps}s hold${v.unilateral?' per side':''}. Progress the hold by 5s when every set is completed cleanly; progress leverage only after duration is solid.`};
  if(lift.profile==='athletic')return {...base,status:weight===null?'calibrate':'ready',reason:weight===null?
    `Choose a familiar load for ${lift.reps} reps at RPE 7–8. The first working set anchors this lift.`:
    `Week ${program.week}: ${lift.sets} sets of ${lift.reps} reps at RPE 7–8 (${Math.round((lift.intensity??0)*100)}% of training max). Controlled eccentric, maximum intended concentric speed, no grinding reps. Complete all ${lift.sets} sets cleanly with ~2 reps in reserve to add ${lift.increment} lbs next week.`};
  return {...base,status:weight===null?'calibrate':'ready',reason:weight===null?
    `Choose a familiar light working load. The first working set anchors this side's load; ${lift.repOutTarget===null?'build clean reps.':'the final set is your rep-out set.'}`:
    final?`Aim to match or beat ${lift.repOutTarget} clean reps. Stop when another full rep with good form is not possible. Record actual reps; RIR is not required.`:
    (lift.profile==='main'||lift.profile==='auxiliary')
      ?`Week ${program.week}: ${lift.sets} sets${v.unilateral?' per side':''} of ${lift.reps} reps at 1-2 RIR. Every set should feel hard but not maximal. Complete all ${lift.sets} sets to add ${lift.increment} lbs to your training max next week.`
      :`Week ${program.week}: ${lift.sets} sets${v.unilateral?' per side':''}, ${lift.reps}${lift.reps!==lift.maxReps?'–'+lift.maxReps:''} reps${lift.repOutTarget!==null?`, then ${lift.repOutTarget}+ on the final set`:''}. ${lift.profile==='controlled'?'Keep the tempo controlled; reaching the final-set target raises the load next session.':'Weight stays fixed within this workout.'}`};
}
