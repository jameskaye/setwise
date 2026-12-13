import type {Variant} from './model';
import type {Prescription} from './routine';
import type {ProgramLift} from './rtf';

export function variantPrescription(v:Variant):Prescription{
 const min=Math.min(v.minReps,v.maxReps);
 return {variantId:v.id,sets:v.defaultSets,minReps:min,maxReps:v.maxReps,targetRir:2};
}
export function controlledLift(v:Variant,p=variantPrescription(v)):ProgramLift{
 return {variantId:v.id,profile:'controlled',sets:p.sets,reps:p.minReps,maxReps:p.maxReps,
  repOutTarget:null,intensity:null,trainingMax:{},weight:{},increment:v.increment,modified:true};
}
