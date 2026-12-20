import type {LoggedSet,Variant} from './model';
import type {Prescription} from './routine';
import {roundLoad,type ProgramLift} from './rtf';

export function variantPrescription(v:Variant):Prescription{
 const min=Math.min(v.minReps,v.maxReps);
 return {variantId:v.id,sets:v.defaultSets,minReps:min,maxReps:v.maxReps,targetRir:2};
}
export function controlledLift(v:Variant,p=variantPrescription(v)):ProgramLift{
 return {variantId:v.id,profile:'controlled',sets:p.sets,reps:p.minReps,maxReps:p.maxReps,
  repOutTarget:null,intensity:null,trainingMax:{},weight:{},increment:v.increment,modified:true};
}
// Weight for a swapped-in lift calibrated from its own history, converted
// to the substitute's prescribed rep scheme. Copying the demonstrated
// weight verbatim only matches when it was performed at the prescribed
// reps and effort: 155x5 prescribed as 155x3 @ 2 RIR is far too light,
// and a heavy triple prescribed for 8 reps is unmakeable (Dec 20, 2026).
// Convert through Epley effective reps (reps + RIR; an unrecorded RIR
// counts as 2, the convention recommend() already uses), the same Epley
// relationship the swap TM re-anchor and liftOutcome use. Differences
// under 2 effective reps are within day-to-day variation and usually
// round back to the same increment, so the demonstrated weight is kept
// exactly — calibration behaviour is unchanged when the rep scheme
// already matches the history.
export function calibratedSwapWeight(
 demonstrated:Pick<LoggedSet,'weight'|'reps'|'rir'>,
 targetReps:number,targetRir:number,increment:number):number{
 const demonstratedEffective=demonstrated.reps+(demonstrated.rir??2);
 const targetEffective=targetReps+targetRir;
 if(demonstrated.reps<1||Math.abs(demonstratedEffective-targetEffective)<2)return demonstrated.weight;
 const e1rm=demonstrated.weight*(1+demonstratedEffective/30);
 return roundLoad(e1rm/(1+targetEffective/30),increment);
}
