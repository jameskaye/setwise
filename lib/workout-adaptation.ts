import type {Session, Variant} from './model';
import type {Prescription} from './routine';
import type {ProgramLift, ProgramProfile} from './rtf';

export function variantPrescription(v:Variant):Prescription{
 const min=Math.min(v.minReps,v.maxReps);
 return {variantId:v.id,sets:v.defaultSets,minReps:min,maxReps:v.maxReps,targetRir:2};
}
export function controlledLift(v:Variant,p=variantPrescription(v)):ProgramLift{
 return {variantId:v.id,profile:'controlled',sets:p.sets,reps:p.minReps,maxReps:p.maxReps,
  repOutTarget:null,intensity:null,trainingMax:{},weight:{},increment:v.increment,modified:true};
}
// Profile is authoritative where available. Recognize common names for
// custom variants that have no program profile yet.
export function isImpactExercise(v:Variant,profiles:ProgramProfile[]=[]){
 return !profiles.includes('isometric')&&(profiles.some(p=>p==='plyometric'||p==='sprint')||
  /\b(?:jump\w*|sprint\w*|pogo\w*|hops?|bounds?|shuttle\w*|plyo\w*|running|cutting)\b/i.test(v.name));
}
export function adaptStrength(session:Session, chosen:Variant[], variants:Variant[]){
 const ids=chosen.map(v=>v.id);
 const previous=session.rules.program!;
 const lifts=chosen.map(v=>{
  const old=previous.lifts.find(l=>l.variantId===v.id);
  const current=session.prescriptions?.find(p=>p.variantId===v.id);
  if(old?.profile==='isometric'){
   const sets=Math.min(old.sets,2);
   return {p:{variantId:v.id,sets,minReps:old.reps,maxReps:old.reps,targetRir:3},lift:{...old,sets,modified:true}};
  }
  const typical=variantPrescription(v);
  const base=old?.profile==='accessory'||old?.profile==='controlled'?current??typical:typical;
  const p={variantId:v.id,minReps:base.minReps,maxReps:base.maxReps,sets:Math.min(base.sets,2),targetRir:3};
  return {p,lift:controlledLift(v,p)};
 });
 const skipped=[...new Set([...(session.rules.skipped??[]),...session.plan.filter(id=>!ids.includes(id))])];
 const rules={...session.rules,adaptation:'low-impact' as const,skipped,
  supersets:session.rules.supersets?.filter(pair=>pair.every(id=>ids.includes(id))),
  program:{...previous,advance:false,lifts:lifts.map(l=>l.lift)}};
 delete rules.contrast;
 delete rules.swappedLifts;
 // Retain existing exercise constraints and previously skipped options.
 const plan=[...ids,...session.plan.filter(id=>!ids.includes(id)&&variants.some(v=>v.id===id))];
 return {plan,prescriptions:lifts.map(l=>l.p),rules};
}
