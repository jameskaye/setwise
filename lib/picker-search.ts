import type {LoggedSet,Variant} from './model';

export interface PickerMatch {v:Variant; last:string|null; lastAt:number;}

// Free-text search across the exercise variant catalog, as used by the
// "Your workout" picker. Matches by name/equipment, substring,
// case-insensitive, so "hammer curl" finds "Hammer curl". Variants already
// in the workout lineup are excluded. Matches come history-first (most
// recent working set first) with the "Last: X lb x Y" label, then by name.
export function searchPickerVariants(variants:Variant[], sets:LoggedSet[], planIds:string[], query:string):PickerMatch[] {
  const q=query.trim().toLowerCase();
  const inPlan=new Set(planIds);
  const cands=variants.filter(v=>{
    if(inPlan.has(v.id))return false;
    if(!q)return true;
    return v.name.toLowerCase().includes(q)||v.equipment.toLowerCase().includes(q);
  });
  const withLast=cands.map(v=>{
    const last=sets.filter(s=>s.variantId===v.id&&s.type==='working').sort((a,b)=>b.createdAt-a.createdAt)[0];
    return {v,lastAt:last?.createdAt??0,last:last?(last.weight===0?`Bodyweight × ${last.reps}`:`${last.weight} lb × ${last.reps}`):null};
  });
  withLast.sort((a,b)=>b.lastAt-a.lastAt||a.v.name.localeCompare(b.v.name));
  return withLast;
}

// The name the picker may offer to create from the search box: the trimmed
// query, but only when it matches no catalog variant at all — not by
// substring, and not as an exact name (including variants already in the
// workout). Returns null when there is nothing to create.
export function pickerCreateName(query:string, variants:Variant[]):string|null {
  const name=query.trim();
  if(!name||name.length>100)return null;
  const lower=name.toLowerCase();
  if(variants.some(v=>v.name.toLowerCase()===lower))return null;
  if(searchPickerVariants(variants,[],[],name).length)return null;
  return name;
}
