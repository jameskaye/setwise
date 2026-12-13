'use client';
import {useEffect,useRef,useState} from 'react';
import {Dumbbell,ArrowUpRight,Plus,Minus,Check,ChevronDown,ChevronRight,GripVertical,History,SlidersHorizontal,MessageCircle,ArrowRight,NotebookPen,Undo2,ShieldCheck,LoaderCircle,Activity,X,Flag,ArrowLeft,CheckCheck,Repeat} from 'lucide-react';
import {Tabs,TabsList,TabsTrigger,TabsContent} from '@/components/ui/tabs';
import {Sheet,SheetContent,SheetHeader,SheetTitle,SheetDescription} from '@/components/ui/sheet';
import {Select,SelectTrigger,SelectValue,SelectContent,SelectItem} from '@/components/ui/select';
import {RadioGroup,RadioGroupItem} from '@/components/ui/radio-group';
import {Switch} from '@/components/ui/switch';
import {Toaster,toast} from 'sonner';
import {recommend} from '@/lib/coach';
import {Counter} from '@/components/set-counter';
import {AccountPanel} from '@/components/account-panel';
import {PlanPanel} from '@/components/plan-panel';
import {CoachPanel} from '@/components/coach-panel';
import {newId} from '@/lib/id';
import {METRICS,metricById,perSideMetricsForVariant} from '@/lib/metrics';
import {isImpactExercise} from '@/lib/workout-adaptation';
import {searchPickerVariants,pickerCreateName} from '@/lib/picker-search';
import {sessionVariant,reorderRoutineExercises,orderedRoutineWorkouts,describeLiftConfig} from '@/lib/routine';
import type {Routine} from '@/lib/routine';
import {completedRounds} from '@/lib/set-sides';
import {supersetFor,nextAfterSavedSet} from '@/lib/supersets';
import {programWeek,nextProgramWorkout,isProgramDeloadWeek,isDeloadSession,liftOutcome} from '@/lib/rtf';
import type {Snapshot,Variant,Session,Side,SetType,LoggedSet} from '@/lib/model';
const empty:Snapshot={exercises:[],variants:[],sessions:[],sets:[],messages:[],progressions:[]};
const date=(n:number)=>n?new Date(n).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'}):'Date not supplied';
const typeLabels={working:'Working',warmup:'Warmup',backoff:'Backoff',drop:'Drop set'};
const sideLabel=(s:Side)=>s==='left'?'L':s==='right'?'R':s==='unknown'?'Side unknown':'';
// A logged set or recommendation with weight 0 is bodyweight, never "0 lb".
const weightLabel=(weight:number|null|undefined,reps:number|null|undefined)=>weight===0?`Bodyweight × ${reps}`:weight===null||weight===undefined?'—':`${weight} lb × ${reps}`;
function Choice({value,onChange,label,items}:{value:string;onChange:(s:string)=>void;label:string;items:[string,string][]}){return <Select value={value} onValueChange={onChange}><SelectTrigger aria-label={label} className="choice"><SelectValue/></SelectTrigger><SelectContent position="popper">{items.map(([id,name])=><SelectItem value={id} key={id} className="choice-item">{name}</SelectItem>)}</SelectContent></Select>;}
function Segments({value,onChange,label,items}:{value:string;onChange:(v:string)=>void;label:string;items:{id:string;label:string;hint?:string}[]}){return <RadioGroup value={value} onValueChange={onChange} aria-label={label} className="segments" style={{gridTemplateColumns:`repeat(${items.length},1fr)`}}>{items.map(i=><label className={`segment ${value===i.id?'selected':''}`} key={i.id}><RadioGroupItem value={i.id} aria-label={i.label}/><span>{i.label}</span>{i.hint&&<small>{i.hint}</small>}</label>)}</RadioGroup>;}
// Exercises tab: the full variant catalog with the same search as the
// "Your workout" picker — substring, case-insensitive, name/equipment,
// history-first with a "Last: X lb × Y" (or "Last: Bodyweight × Y") line.
export function ExerciseCatalog({variants,sets,initialQuery='',onEditTargets,onAddVariant}:{variants:Variant[];sets:LoggedSet[];initialQuery?:string;onEditTargets:(v:Variant)=>void;onAddVariant:(v:Variant)=>void}){
 const [query,setQuery]=useState(initialQuery);
 const searching=query.trim()!=='';
 const results=searching?searchPickerVariants(variants,sets,[],query):null;
 const shown=results??variants.map(v=>({v,last:null as string|null}));
 return <><label className="form-field exercise-search"><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search exercises — name or equipment" maxLength={80} aria-label="Search exercises"/></label>{searching&&!results!.length&&<p className="muted">No matches for “{query.trim()}”.</p>}<div className="variant-grid">{shown.map(({v,last})=><article className="variant-card" key={v.id}><div className="variant-card-top"><span className="equipment-icon"><Dumbbell size={22}/></span><span className="tag">{v.unilateral?'Unilateral':'Bilateral'}</span></div><h2>{v.name}</h2><p>{v.equipment}</p>{last&&<p className="muted small-copy">Last: {last}</p>}<div className="variant-stats"><span>{v.minReps}–{v.maxReps} reps</span><span>{v.defaultSets} sets</span><span>{v.increment} lb steps</span></div><small>Load: {v.loadMode}</small><div className="variant-actions"><button className="text-button" onClick={()=>onEditTargets(v)}>Edit targets <SlidersHorizontal size={15}/></button><button className="icon-button" aria-label={`Add variant of ${v.name}`} onClick={()=>onAddVariant(v)}><Plus size={19}/></button></div></article>)}</div></>;
}

// Plan tab: the saved routine in week order (Thu–Sun), with the contrast
// pairs and the linked variants' own program configs — both were omitted
// before, so the tab showed Fri before Thu and hid the linked TMs.
export function SavedRoutineSection({routine,variants}:{routine:Routine;variants:Variant[]}){
 const name=(id:string)=>variants.find(v=>v.id===id)?.name??id;
 return <section className="panel-card saved-routine"><h2>{routine.name}</h2><p className="muted">{routine.program?"21 weeks · deloads at 7, 14, 21 · progression works without the coach":"Saved routine"}</p>{orderedRoutineWorkouts(routine).map(({workout:w,weekday})=><div className="history-exercise" key={w.id}><h3>{weekday?`${weekday} · `:''}{w.name}</h3>{w.contrast&&<p className="muted small-copy">Contrast: {w.contrast.pair.map(name).join(" ↔ ")} · {w.contrast.restAfterFirst}s after {name(w.contrast.pair[0])} / {w.contrast.restAfterSecond}s after {name(w.contrast.pair[1])}</p>}{w.supersets?.map((pair,i)=><p className="muted small-copy" key={i}>Superset: {pair.map(name).join(" ↔ ")}</p>)}{w.exercises.map(e=>{const lift=routine.program?.lifts.find(l=>l.workoutId===w.id&&l.variantId===e.variantId);return <p key={e.variantId}>{name(e.variantId)}{(e.linkedVariants?.length??0)>0?` (or ${e.linkedVariants!.map(name).join(' / ')})`:''}: {e.sets} sets · {e.minReps}–{e.maxReps} reps · {e.targetRir} RIR{routine.program?` · ${lift?describeLiftConfig(lift):'accessory'}`:''}</p>;})}{w.exercises.flatMap(e=>(e.linkedVariants??[]).map(id=>{const ll=routine.program?.lifts.find(l=>l.workoutId===w.id&&l.variantId===id);return ll?<p className="muted small-copy" key={id}>Linked: {name(id)} — {describeLiftConfig(ll)}</p>:null;}))}</div>)}</section>;
}
export default function WorkoutApp({initialData,initialTab}:{initialData?:Snapshot;initialTab?:string}){
 const [data,setData]=useState<Snapshot>(initialData??empty),[loading,setLoading]=useState(!initialData),[error,setError]=useState(''),[busy,setBusy]=useState(false),[tab,setTab]=useState(initialTab??'train');
 const [selected,setSelected]=useState(initialData?.sessions.find(s=>s.status==='active')?.plan[0]??''),[side,setSide]=useState<Side>('left'),[kind,setKind]=useState<SetType>('working'),[draft,setDraft]=useState<{weight:number|null;reps:number|null}|null>(null),[rir,setRir]=useState('2');
 const [panel,setPanel]=useState(''),[painLocation,setPainLocation]=useState(''),[painSeverity,setPainSeverity]=useState(0),[setNote,setSetNote]=useState(''),[reordering,setReordering]=useState(false);
 const [search,setSearch]=useState('');
 const [strengthIds,setStrengthIds]=useState<string[]>([]);
 const [swappedFrom,setSwappedFrom]=useState<string|null>(null);
 const [sessionName,setSessionName]=useState('Workout'),[notes,setNotes]=useState(''),[historyId,setHistoryId]=useState(''),[historyVariant,setHistoryVariant]=useState('all');
 const [clock,setClock]=useState(Date.now()),[lastSaved,setLastSaved]=useState(false),[targetVariant,setTargetVariant]=useState<Variant|null>(null);
 const [form,setForm]=useState({exerciseId:'new',baseName:'',name:'',equipment:'Dumbbells',unilateral:false,loadMode:'per dumbbell',increment:5,minReps:8,maxReps:12,defaultSets:3});
 const [workoutId,setWorkoutId]=useState('');
 const [variantChoices,setVariantChoices]=useState<Record<string,string>>({});
 const [autoSuperset,setAutoSuperset]=useState(true),[pairDraft,setPairDraft]=useState('none'),[pairBase,setPairBase]=useState<[string,string][]>([]);
 const [measure,setMeasure]=useState<number|null>(null),[measureFormal,setMeasureFormal]=useState(false),[measureTiming,setMeasureTiming]=useState<'hand'|'electronic'>('hand');
 const [measureBySide,setMeasureBySide]=useState<{left:number|null;right:number|null}>({left:null,right:null});
 const [metricDrafts,setMetricDrafts]=useState<Record<string,{value:string;timing:'hand'|'electronic';formal:boolean}>>({});
 const [nowMs,setNowMs]=useState(Date.now()),[restSkipped,setRestSkipped]=useState<string|null>(null);
 useEffect(()=>{setAutoSuperset(localStorage.getItem('setwise-auto-superset')!=='false');},[]);
 const [unsaved,setUnsaved]=useState<Record<string,unknown>|null>(null),[online,setOnline]=useState(true);
 const loadedOnce=useRef(false),identity=useRef(initialData?.account?.id);
 useEffect(()=>{const update=()=>setOnline(navigator.onLine);update();window.addEventListener('online',update);window.addEventListener('offline',update);return()=>{window.removeEventListener('online',update);window.removeEventListener('offline',update);};},[]);
 useEffect(()=>{if(!data.account)return;const key='setwise-pending-set:'+data.account.id;try{let raw=localStorage.getItem(key);const legacy=localStorage.getItem('setwise-pending-set');if(!raw&&legacy){const parsed=JSON.parse(legacy);if(data.sessions.some(s=>s.id===parsed.sessionId)){raw=legacy;localStorage.setItem(key,legacy);localStorage.removeItem('setwise-pending-set');}}setUnsaved(raw?JSON.parse(raw):null);}catch{setUnsaved(null);}},[data.account?.id]);
 useEffect(()=>{const refresh=(e:PageTransitionEvent)=>{if(e.persisted)void reload();};window.addEventListener('pageshow',refresh);return()=>window.removeEventListener('pageshow',refresh);},[]);
 function rememberSet(value:Record<string,unknown>|null){setUnsaved(value);try{if(value)localStorage.setItem('setwise-pending-set:'+data.account?.id,JSON.stringify(value));else localStorage.removeItem('setwise-pending-set:'+data.account?.id);}catch{}}
 async function retrySet(){if(!unsaved)return;const d=await mutate(unsaved);if(d){rememberSet(null);pending.current=null;setDraft(null);advanceAfterSave(d,unsaved);toast.success('Set saved to your history');}}

 const inFlight=useRef(false),pending=useRef<{key:string;id:string}|null>(null);
 const session=data.sessions.find(s=>s.status==='active');
 const rawVariant=data.variants.find(v=>v.id===selected&&(!session||session.plan.includes(v.id)))??data.variants.find(v=>v.id===session?.plan[0])??data.variants[0];
 const variant=rawVariant?sessionVariant(rawVariant,session):undefined;
 const activeSide:Side='both';
 const superset=variant?supersetFor(session,variant.id):undefined;
 const cues=variant&&session?session.prescriptions?.find(p=>p.variantId===variant.id)?.cues:undefined;
 // Contrast rest timer: rest after the last logged set in the pair. Once
 // both exercises in the pair are finished (prescribed sets logged, or
 // skipped) there is nothing left to rest for, so the timer hides.
 const contrast=session?.rules.contrast;
 const lastWorkoutSet=data.sets.filter(s=>s.sessionId===session?.id).sort((a,b)=>a.createdAt-b.createdAt).at(-1);
 const contrastPairDone=(id:string)=>{
  if(!session)return true;
  if(session.rules.skipped?.includes(id))return true;
  const raw=data.variants.find(v=>v.id===id);
  if(!raw)return true;
  const v=sessionVariant(raw,session);
  const sets=data.sets.filter(s=>s.sessionId===session.id&&s.variantId===id&&s.type!=='warmup');
  return completedRounds(sets,!!v.unilateral)>=(session.rules.maxSets??v.defaultSets);
 };
 const contrastDone=contrast?contrast.pair.every(contrastPairDone):false;
 const contrastActive=!!(contrast&&!contrastDone&&lastWorkoutSet&&contrast.pair.includes(lastWorkoutSet.variantId)&&restSkipped!==lastWorkoutSet.id);
 const contrastRest=contrastActive&&contrast&&lastWorkoutSet?(lastWorkoutSet.variantId===contrast.pair[0]?contrast.restAfterFirst:contrast.restAfterSecond):0;
 const contrastPairedId=contrastActive&&contrast&&lastWorkoutSet?contrast.pair.find(id=>id!==lastWorkoutSet.variantId)??'':'';
 const contrastPairedName=data.variants.find(v=>v.id===contrastPairedId)?.name??'the paired exercise';
 const contrastRemaining=contrastActive&&lastWorkoutSet?contrastRest-Math.max(0,Math.floor((nowMs-lastWorkoutSet.createdAt)/1000)):0;
 useEffect(()=>{if(!contrastActive)return;const t=setInterval(()=>setNowMs(Date.now()),1000);return()=>clearInterval(t);},[contrastActive,lastWorkoutSet?.id]);
 function openSuperset(){setPairDraft(superset?.find(id=>id!==variant?.id)??'none');setPairBase(session?.rules.supersets??[]);setPanel('supersets');}
 function advanceAfterSave(d:Snapshot,saved:Record<string,unknown>){
  const active=d.sessions.find(s=>s.id===saved.sessionId&&s.status==='active');if(!active)return;
  const next=nextAfterSavedSet(d,active,String(saved.variantId),String(saved.type),autoSuperset);
  if(next&&'finish' in next){setPanel('finish');return;}if(next)choose(next.variantId);

 }
 async function undoSupersetSet(){const last=workoutSets.at(-1);if(!last||!session)return;const d=await mutate({action:'undo',setId:last.id,sessionId:session.id});if(d){choose(last.variantId);setSide(last.side==='right'?'right':'left');toast('Last set undone');}}
 const strengthOptions=data.variants.filter(v=>!session?.rules.skipped?.includes(v.id)&&!isImpactExercise(v,[
  ...(session?.rules.program?.lifts??[]).filter(l=>l.variantId===v.id).map(l=>l.profile),
  ...(data.routine?.routine.program?.lifts??[]).filter(l=>l.variantId===v.id).map(l=>l.profile),
 ]));
 function openStrengthAdjustment(){
  if(!session?.rules.program)return;
  const defaultProfiles=['accessory','controlled','isometric'];
  setStrengthIds(session.plan.filter(id=>strengthOptions.some(v=>v.id===id)&&session.rules.program!.lifts.some(l=>l.variantId===id&&defaultProfiles.includes(l.profile))));
  setPanel('adapt');
 }
 const rec=variant&&session?recommend(variant,session,data.sets,activeSide,kind,clock):null;
 // Variants measured per side (skater bounds): the set covers both sides
 // but the distance is recorded separately for the left and right bound,
 // so the lateral-bound asymmetry stays meaningful.
 const perSide=variant?perSideMetricsForVariant(variant.id):null;
 const weight=draft?draft.weight:rec?.weight??null,reps=draft?draft.reps:rec?.reps??10;
 const workoutSets=data.sets.filter(s=>s.sessionId===session?.id).sort((a,b)=>a.createdAt-b.createdAt);
 const currentSets=workoutSets.filter(s=>s.variantId===variant?.id);
 const previous=data.sets.filter(s=>s.variantId===variant?.id&&s.sessionId!==session?.id&&s.type==='working').sort((a,b)=>b.createdAt-a.createdAt);
 const previousSession=previous[0]?.sessionId;
 const previousSets=previous.filter(s=>s.sessionId===previousSession);
 const count=completedRounds(currentSets.filter(s=>s.type!=='warmup'),!!variant?.unilateral);
 const goal=variant?.defaultSets??3;
 const nextWorkout=data.routine?nextProgramWorkout(data.routine.routine,data.sessions):undefined;
 const selectedWorkoutId=workoutId||nextWorkout?.id||'';
 const selectedTemplate=data.routine?.routine.workouts.find(w=>w.id===selectedWorkoutId);
 const selectedWeek=data.routine?programWeek(data.routine.routine,selectedWorkoutId,data.sessions):1;
 // Deload on either calendar: an SBS deload week (7/14/21) or the athletic
 // block's deload week (block week 5 = SBS week 15 in production). The old
 // isDeload(week) check missed the block deload, so week 15 was never
 // labelled a deload on the welcome card.
 const selectedDeload=data.routine?isProgramDeloadWeek(data.routine.routine,selectedWorkoutId,data.sessions):false;
 async function reload(){setLoading(true);setError('');try{const r=await fetch('/api/workout',{cache:'no-store'});if(r.status===401&&document.documentElement.dataset.host==='standalone'){window.location.assign('/login');return;}const d=await r.json();if(!r.ok)throw new Error(d.error);if(identity.current&&d.account?.id!==identity.current){setPanel('');setDraft(null);setWorkoutId('');loadedOnce.current=false;}identity.current=d.account?.id;setData(d);if(!loadedOnce.current){const active=d.sessions.find((s:Session)=>s.status==='active');const last=d.sets.filter((s:LoggedSet)=>s.sessionId===active?.id).sort((a:LoggedSet,b:LoggedSet)=>b.createdAt-a.createdAt)[0];const next=active&&last?nextAfterSavedSet(d,active,last.variantId,last.type,localStorage.getItem('setwise-auto-superset')!=='false'):null;setSelected(next&&'variantId' in next?next.variantId:(active?.rules.adaptation?active.plan.find((id:string)=>!active.rules.skipped?.includes(id)):last?.variantId)||active?.plan[0]||d.variants[0]?.id);if(next&&'finish' in next)setPanel('finish');loadedOnce.current=true;}}catch(e){setError((e as Error).message);}finally{setLoading(false);}}
 useEffect(()=>{if(!initialData)void reload();const timer=setInterval(()=>setClock(Date.now()),15000);return()=>clearInterval(timer);},[]);
 async function mutate(body:Record<string,unknown>):Promise<Snapshot|null>{
  if(inFlight.current)return null;inFlight.current=true;setBusy(true);setError('');
  try{const r=await fetch('/api/workout',{method:'POST',headers:{'Content-Type':'application/json',...(data.account?{'X-Setwise-Account':data.account.id}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});const d=await r.json();if(!r.ok)throw new Error(d.error);setData(d);setLastSaved(true);return d;}catch(e){setError((e as Error).message);return null;}finally{inFlight.current=false;setBusy(false);}
 }
 function choose(id:string){setSelected(id);setSide('left');setKind('working');setDraft(null);setRir('2');setPainLocation('');setPainSeverity(0);setSetNote('');setPanel('');setTab('train');setMeasure(null);setMeasureFormal(false);setMeasureBySide({left:null,right:null});}
 async function log(){if(!session||!variant||weight===null||reps===null||!Number.isInteger(reps)||(!rec?.repOut&&reps<1)||unsaved)return;
  // Per-side variants (skater bounds) do not send a single measure with the
  // set: the server would file it under the left metric only. The set is
  // logged without a measure and each side is recorded separately below.
  const perSideMeasure=perSide&&rec?.measureUnit?measureBySide:null;
  const payload={action:'log',sessionId:session.id,variantId:variant.id,weight,reps,rir:rec?.program?null:Number(rir),side:activeSide,type:kind,painLocation,painSeverity,note:setNote,...(measure!==null&&rec?.measureUnit&&!perSideMeasure?{measure,timingMethod:rec.measureUnit==='s'?measureTiming:undefined,formal:measureFormal}:{})};
  const key=JSON.stringify(payload);if(pending.current?.key!==key)pending.current={key,id:newId()};
  const request={...payload,id:pending.current!.id};rememberSet(request);const d=await mutate(request);if(!d)return;rememberSet(null);pending.current=null;
  setDraft(null);setKind('working');setPainSeverity(0);setPainLocation('');setSetNote('');setRir('2');setClock(Date.now());setMeasure(null);setMeasureFormal(false);
  if(perSideMeasure){for(const side of ['left','right'] as const){const value=perSideMeasure[side];if(value===null)continue;const m=perSide!.find(p=>p.side===side)!;const md=await mutate({action:'record_metric',id:newId(),metricId:m.metricId,value,unit:m.unit,formal:measureFormal,side,sessionId:session.id,setId:request.id});if(!md)toast.error(`Could not save the ${side} bound — re-enter it in Performance`);}setMeasureBySide({left:null,right:null});}
  advanceAfterSave(d,request);
  toast.success(rec?.bodyweight?`Bodyweight × ${reps} saved${variant.unilateral?` · both sides`:''}`:`${weight} lb × ${reps} saved${variant.unilateral?` · both sides`:''}`);
  if('vibrate' in navigator)navigator.vibrate(30);
 }
 async function saveMetric(metricId:string){const def=metricById(metricId);const draft=metricDrafts[metricId]??{value:'',timing:'hand' as const,formal:false};const value=Number(draft.value);if(!def||!Number.isFinite(value)||value<=0)return;const isSprint=metricId==='sprint-10m'||metricId==='shuttle-5-10-5';const d=await mutate({action:'record_metric',id:newId(),metricId,value,unit:def.unit,...(isSprint?{timingMethod:draft.timing}:{}),formal:draft.formal,side:'both',...(session?{sessionId:session.id}:{})});if(d){setMetricDrafts(m=>({...m,[metricId]:{...draft,value:''}}));toast.success(`${def.name} attempt saved`);}}
 async function start(){const template=selectedTemplate;const plan=data.sessions.filter(s=>s.status!=='seed').sort((a,b)=>b.startedAt-a.startedAt)[0]?.plan??data.variants.slice(0,5).map(v=>v.id);const d=await mutate({action:'start',id:newId(),name:template?.name||sessionName.trim()||'Workout',plan:template?.exercises.map(e=>e.variantId)??plan,...(template?{workoutId:template.id,expectedRoutineRevision:data.routine!.revision}:{}),...(Object.keys(variantChoices).length?{variantChoices}:{})});if(d){setVariantChoices({});setTab('train');choose(d.sessions.find(s=>s.status==='active')!.plan[0]);}}
 function editSession(){setNotes(session?.notes??'');setSessionName(session?.name??'Workout');setPanel('session');}
 async function addToPlan(id:string){if(!session)return;const d=await mutate({action:'session',sessionId:session.id,name:session.name,notes:session.notes,plan:[...session.plan,id]});if(d)choose(id);}
 // Swap the current exercise for another variant (free-text search). Uses
 // force:true so any variant can be swapped in, not just linked ones; logged
 // sets move to the new variant.
 async function swapExercise(toId:string){if(!session||!variant)return;const fromId=variant.id;const d=await mutate({action:'swap_variant',sessionId:session.id,from:fromId,to:toId,force:true});if(d){setSwappedFrom(fromId);choose(toId);setSearch('');toast.success('Exercise swapped');}}
 // Persist the swapped-in exercise as the default for this workout in future sessions.
 async function makeDefault(){if(!session||!variant||!session.rules.program||!swappedFrom)return;const d=await mutate({action:'make_default',workoutId:session.rules.program.workoutId,oldVariantId:swappedFrom,newVariantId:variant.id});if(d){setSwappedFrom(null);toast.success('Saved as default for future sessions');}}
 // Drag-to-reorder state. dragSt holds the mutable drag info; dragId/dragOrder/ghostTop trigger renders.
 const [dragId,setDragId]=useState<string|null>(null),[dragOrder,setDragOrder]=useState<string[]|null>(null),[ghostTop,setGhostTop]=useState(0);
 const listRef=useRef<HTMLDivElement|null>(null),dragSt=useRef<{startY:number;rowTop:number;rowLeft:number;rowWidth:number}|null>(null);
 function beginDrag(e:React.PointerEvent,id:string){
  if(!session||busy||!listRef.current)return;
  const el=listRef.current.querySelector(`[data-slot="${id}"]`) as HTMLElement|null;
  if(!el)return;
  const rect=el.getBoundingClientRect();
  dragSt.current={startY:e.clientY,rowTop:rect.top,rowLeft:rect.left,rowWidth:rect.width};
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  setDragId(id);setDragOrder(session.plan.slice());setGhostTop(rect.top);
 }
 function moveDrag(e:React.PointerEvent){
  const st=dragSt.current,listEl=listRef.current;
  if(!dragId||!dragOrder||!st||!listEl)return;
  setGhostTop(st.rowTop+(e.clientY-st.startY));
  const slots=[...listEl.querySelectorAll('[data-slot]')] as HTMLElement[];
  let target=dragOrder.length-1;
  for(let i=0;i<slots.length;i++){const r=slots[i].getBoundingClientRect();if(e.clientY<r.top+r.height/2){target=i;break;}}
  const from=dragOrder.indexOf(dragId);
  if(target!==from){const next=dragOrder.slice();next.splice(from,1);next.splice(target,0,dragId);setDragOrder(next);}
 }
 async function endDrag(){
  const st=dragSt.current,order=dragOrder,id=dragId;
  dragSt.current=null;setDragId(null);setDragOrder(null);
  if(!st||!order||!id||!session)return;
  if(JSON.stringify(order)===JSON.stringify(session.plan))return;
  const d=await mutate({action:'session',sessionId:session.id,name:session.name,notes:session.notes,plan:order});
  if(!d)return;
  // Persist the reorder to the routine template so future sessions of this
  // workout start in the new order (same pattern as the superset fix: the
  // session keeps its own plan, the template is re-saved). Free workouts
  // have no template, so there is nothing to persist.
  const workoutId=session.rules.program?.workoutId;
  const saved=d.routine?.routine;
  if(!workoutId||!saved||!d.routine)return;
  const reordered=reorderRoutineExercises(saved,workoutId,order);
  if(!reordered||reordered===saved)return;
  const t=await mutate({action:'save_routine',requestId:newId(),expectedRevision:d.routine.revision,reason:`Reordered ${workoutId} exercises`,routine:reordered});
  if(t)toast.success('Order saved for future sessions');
  else toast.error('Order saved for this workout, but the routine template could not be updated — reorder again to update future sessions.');
 }
 function stopReordering(){dragSt.current=null;setDragId(null);setDragOrder(null);setReordering(false);}
 function rowInner(id:string){
  const raw=data.variants.find(v=>v.id===id);
  if(!raw||!session)return null;
  const v=sessionVariant(raw,session);
  const sets=workoutSets.filter(s=>s.variantId===id&&s.type!=='warmup');
  const n=completedRounds(sets,!!v.unilateral);
  const done=n>=(session.rules.maxSets??v.defaultSets),skipped=session.rules.skipped?.includes(id);
  return <><span className={`exercise-number ${done?'done':''}`}>{done?<Check size={16}/>:String(session.plan.indexOf(id)+1).padStart(2,'0')}</span><span><strong>{v.name}</strong><small>{skipped?'Skipped today':`${n} / ${session.rules.maxSets??v.defaultSets} sets${v.unilateral?' per side':''}`}</small></span></>;
 }
 function nextExercise(){
  if(!session||!variant)return;
  const available=(v:Variant,side:Side)=>['ready','calibrate'].includes(recommend(v,session,data.sets,side,'working',clock).status);

  const start=session.plan.indexOf(variant.id);const ordered=session.plan.slice(start+1).concat(session.plan.slice(0,start));
  for(const id of ordered){const v=data.variants.find(v=>v.id===id);if(!v)continue;for(const side of ['both'] as Side[]){if(available(v,side)){choose(id);setSide(side==='right'?'right':'left');return;}}}
  setPanel('finish');
 }
 function ruleChips(s:Session){const r=s.rules;return <div className="rule-chips">{r.easy&&<span>Easy mode</span>}{r.maxSets&&<span>{r.maxSets} sets / side</span>}{r.minReps&&<span>{r.minReps}–{r.maxReps} reps</span>}{r.targetRir!==undefined&&<span>{r.targetRir}{r.targetRir===3?'+':''} RIR</span>}{r.deadline&&<span>{Math.max(0,Math.ceil((r.deadline-clock)/60000))} min left</span>}{!!r.skipped?.length&&<span>{r.skipped.length} skipped</span>}</div>;}
 // Create a brand-new variant from the picker search box and swap it in
 // for the current exercise (program workout) or add it to the lineup
 // (free workout). It is created under the current exercise's base
 // exercise, so a Hammer curl created while swapping a Dumbbell curl
 // joins the Biceps curl family, with dumbbell defaults (bilateral,
 // per dumbbell, 5 lb steps, 8–12 reps, accessory). Calibration follows
 // the normal swap path: the new variant has no history yet, so the
 // recommendation calibrates from a familiar light load.
 async function createFromPicker(name:string){if(!session||!variant||busy)return;const id=newId();const d=await mutate({action:'variant',id,exerciseId:variant.exerciseId,baseName:'',name,equipment:'Dumbbells',unilateral:false,loadMode:'per dumbbell',increment:5,minReps:8,maxReps:12,defaultSets:3});if(!d)return;if(session.rules.program)await swapExercise(id);else await addToPlan(id);}
 function exerciseList(picker=false){const plan=session?.plan??[];const order=(picker&&reordering&&dragOrder)?dragOrder:plan;
 // Free-text search across the variant catalog, history-first. While a
 // query is typed the lineup is hidden so the modal shows matches, not
 // the current workout; with no match the picker offers to create the
 // exercise instead of leaving a dead end.
 const searching=picker&&!reordering&&search.trim()!=='';
 const results=picker?searchPickerVariants(data.variants,data.sets,session?.plan??[],search):[];
 const createName=picker?pickerCreateName(search,data.variants):null;
 const inPlanExact=picker&&search.trim()?data.variants.some(v=>session?.plan.includes(v.id)&&v.name.toLowerCase()===search.trim().toLowerCase()):false;
 return <div className="exercise-list" ref={picker?listRef:undefined}>{picker&&<label className="form-field"><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search exercises — or type to find one you've done" maxLength={80}/></label>}{!searching&&order.map((id)=>{const inner=rowInner(id);if(!inner)return null;if(picker&&reordering)return <div className={`exercise-row ${id===dragId?'drag-source':''}`} key={id} data-slot={id}>{inner}<span className="drag-handle" onPointerDown={e=>beginDrag(e,id)} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag} aria-label="Drag to reorder"><GripVertical size={20}/></span></div>;return <button className={`exercise-row ${variant?.id===id?'active':''}`} key={id} onClick={()=>choose(id)}>{inner}{variant?.id===id?<span className="now-label">NOW</span>:<ChevronRight size={17}/>}</button>;})}{picker&&!reordering&&results.map(({v,last})=>
   session?.rules.program
    ?<button key={v.id} className="exercise-row" disabled={busy} onClick={()=>swapExercise(v.id)}><Repeat size={20}/><span><strong>{v.name}</strong><small>{last?`Last: ${last} · `:''}Swap with {variant?.name}</small></span></button>
    :<button key={v.id} className="exercise-row" disabled={busy} onClick={()=>addToPlan(v.id)}><Plus size={20}/><span><strong>{v.name}</strong><small>{last?`Last: ${last} · `:''}Add to this workout</small></span></button>
 )}{picker&&!reordering&&createName&&<button key="create" className="exercise-row" disabled={busy} onClick={()=>createFromPicker(createName)}><Plus size={20}/><span><strong>Create “{createName}”</strong><small>Dumbbells · per dumbbell · 8–12 reps · {session?.rules.program?`swapped in for ${variant?.name}`:'added to this workout'}</small></span></button>}{picker&&!reordering&&searching&&!results.length&&!createName&&<p className="muted">No matches for “{search.trim()}”.{inPlanExact?' It is already in this workout.':''}</p>}{picker&&reordering&&dragId&&dragSt.current&&<div className="exercise-row drag-ghost" style={{top:dragSt.current.rowTop,left:dragSt.current.rowLeft,width:dragSt.current.rowWidth,transform:`translateY(${ghostTop-dragSt.current.rowTop}px)`}}>{rowInner(dragId)}</div>}</div>;}
 function setRows(sets:LoggedSet[],undo=false){return <div className="set-list">{sets.map((s,i)=><div className="set-row" key={s.id}><span className="set-index">{s.side==='both'&&data.variants.find(v=>v.id===s.variantId)?.unilateral?'L+R':sideLabel(s.side)||String(i+1).padStart(2,'0')}</span><div><strong>{s.weight===0?'Bodyweight':<>{s.weight} <small>lb</small></>} × {s.reps}</strong><span className="set-meta">{typeLabels[s.type]} · {s.rir===null?'RIR not recorded':`${s.rir===3?'3+':s.rir} RIR`}{s.painSeverity>0?` · ${s.painLocation} pain ${s.painSeverity}/10`:''}</span>{s.note&&<p className="set-note">{s.note}</p>}</div>{undo&&s.id===workoutSets.at(-1)?.id?<button className="icon-button" aria-label="Undo last set" disabled={busy} onClick={async()=>{const d=await mutate({action:'undo',setId:s.id,sessionId:s.sessionId});if(d){setSide(s.side==='right'?'right':'left');setDraft(null);toast('Last set undone');}}}><Undo2 size={18}/></button>:<Check size={17} className="saved-icon"/>}</div>)}</div>;}
 function performanceTab(){
  const summaries=data.metricSummaries;
  const heading=<div className="page-heading"><div><p className="eyebrow">ATHLETIC PERFORMANCE</p><h1>Performance</h1><p className="heading-meta">Jumps, sprints, and strength, tracked over time.</p></div></div>;
  if(!summaries)return <>{heading}<section className="panel-card"><p className="muted">Performance tracking will appear after your next save.</p></section></>;
  const summaryFor=(id:string)=>summaries.find(s=>s.metricId===id);
  const latL=summaryFor('lateral-bound-left')?.lifetimeBest??null,latR=summaryFor('lateral-bound-right')?.lifetimeBest??null;
  const asymmetry=latL!==null&&latR!==null&&Math.max(latL,latR)>0?Math.abs(latL-latR)/Math.max(latL,latR)*100:null;
  return <>{heading}
  {asymmetry!==null&&<section className="panel-card metric-card"><h2>Lateral-bound asymmetry</h2><p className="muted small-copy">{asymmetry.toFixed(1)}% · Left {latL} in · Right {latR} in</p></section>}
  {METRICS.map(m=>{
   const s=summaryFor(m.id);
   const draft=metricDrafts[m.id]??{value:'',timing:'hand' as const,formal:false};
   const isSprint=m.id==='sprint-10m'||m.id==='shuttle-5-10-5';
   const imp=s?.improvement??null,impPct=s?.improvementPct??null;
   const improved=imp!==null&&imp!==0&&(m.direction==='lower'?imp<0:m.direction==='higher'?imp>0:false);
   const fmtDelta=(v:number)=>`${v<0?'−':'+'}${m.format(Math.abs(v))}`;
   const improvementText=imp===null||impPct===null?null:imp===0?'No change vs baseline':`vs baseline: ${fmtDelta(imp)} (${impPct<0?'−':'+'}${Math.abs(impPct).toFixed(1)}%)${m.direction==='monitor'?'':improved?' · improved':' · regressed'}`;
   return <article className="panel-card metric-card" key={m.id}><h2>{m.name}</h2>
    <div className="metric-stats"><span>Latest: <strong>{s?.latest!==null&&s?.latest!==undefined?m.format(s.latest):'—'}</strong></span><span>Best: <strong>{s?.lifetimeBest!==null&&s?.lifetimeBest!==undefined?m.format(s.lifetimeBest):'—'}</strong>{s?.lifetimeBestAt?` · ${date(s.lifetimeBestAt)}`:''}</span><span>Session best: <strong>{s?.sessionBest!==null&&s?.sessionBest!==undefined?m.format(s.sessionBest):'—'}</strong>{s?.sessionBestAt?` · ${date(s.sessionBestAt)}`:''}</span><span>{s?.baseline!==null&&s?.baseline!==undefined?`Baseline: ${m.format(s.baseline)}`:'No formal baseline yet — record a formal test'}</span>{improvementText&&<span>{improvementText}</span>}<span>{s?.attempts??0} {(s?.attempts??0)===1?'attempt':'attempts'}</span>{m.goalLabel&&<span>{m.goalLabel}</span>}</div>
    <div className="metric-form"><label className="form-field">Record an attempt ({m.unit})<input type="number" inputMode="decimal" step={m.unit==='s'?'0.01':'1'} min="0" value={draft.value} placeholder="—" onChange={e=>setMetricDrafts(d=>({...d,[m.id]:{...draft,value:e.target.value}}))}/></label>{isSprint&&<label className="form-field">Timing<Choice label="Timing method" value={draft.timing} onChange={v=>setMetricDrafts(d=>({...d,[m.id]:{...draft,timing:v as 'hand'|'electronic'}}))} items={[['hand','Hand-timed'],['electronic','Electronic']]}/></label>}<label className="switch-field">Formal test<Switch checked={draft.formal} onCheckedChange={v=>setMetricDrafts(d=>({...d,[m.id]:{...draft,formal:v}}))}/></label><button className="primary-small" disabled={busy||!draft.value||Number(draft.value)<=0} onClick={()=>void saveMetric(m.id)}>Save attempt</button></div>
   </article>;})}
  </>;
 }
 const historySession=data.sessions.find(s=>s.id===historyId);
 return <div className="app-shell"><Toaster position="top-center" richColors/><header className="app-header"><a className="brand" href="/" aria-label="Setwise home"><span className="brand-mark"><Dumbbell size={23}/></span>setwise<span className="brand-period">.</span></a><span className="private-label"><ShieldCheck size={15}/> Personal training log</span>{data.account&&<button className="quiet-button" aria-label="Account" onClick={()=>setPanel('account')}>Account</button>}<button className="icon-button" aria-label="Install Setwise" onClick={()=>setPanel('install')}> <Plus size={20}/></button></header>
 <Tabs value={tab} onValueChange={setTab} className="app-tabs"><TabsList className="app-nav" aria-label="Main navigation"><TabsTrigger value="train"><Dumbbell/><span>Train</span></TabsTrigger><TabsTrigger value="history"><History/><span>History</span></TabsTrigger><TabsTrigger value="exercises"><SlidersHorizontal/><span>Exercises</span></TabsTrigger><TabsTrigger value="coach"><NotebookPen/><span>Plan</span></TabsTrigger><TabsTrigger value="performance"><Activity/><span>Performance</span></TabsTrigger></TabsList>
 {!online&&<div className="connection-banner" role="status">You’re offline. Reconnect to save sets. Your current entries stay on this device.</div>}
 {unsaved&&<div className="connection-banner" role="status"><strong>Set waiting for confirmation</strong><p>{Number(unsaved.weight)===0?`Bodyweight × ${String(unsaved.reps)}`:`${String(unsaved.weight)} lb × ${String(unsaved.reps)}`} · {String(unsaved.side)}</p><button className="text-button" disabled={busy} onClick={()=>void retrySet()}>Retry save</button><button className="text-button" disabled={busy} onClick={()=>{rememberSet(null);pending.current=null;}}>Dismiss local draft</button><p className="small-copy">Retry uses the same set ID, so it cannot create a duplicate. Dismissing only clears this device’s draft.</p></div>}
 {error&&<div className="error-banner" role="alert"><span>{error}</span><button onClick={()=>void reload()} disabled={busy}>Reload</button></div>}
 {loading?<div className="loading"><LoaderCircle className="spin"/><h2>Opening your workout…</h2><p>Loading your saved sets and targets.</p></div>:!data.variants.length?<div className="loading"><ShieldCheck/><h2>Workouts are unavailable</h2><p>Use Reload above to reconnect to your account.</p></div>:<>
 <TabsContent value="train">
 {session&&variant&&rec?<>
 <div className="page-heading"><div><p className="eyebrow">{session.rules.program?`WEEK ${session.rules.program.week} OF 21${isDeloadSession(session.rules.program)?" · DELOAD":" · REP-OUT PROGRAM"}`:"YOUR WORKOUT"}</p><h1>{session.name}<button className="icon-button" aria-label="Workout notes and settings" onClick={editSession}><NotebookPen size={19}/></button></h1><p className="heading-meta">{date(session.startedAt)}<span>·</span>{workoutSets.length} {workoutSets.length===1?'set':'sets'} logged</p>{session.rules.program&&<p className="muted small-copy">Week {session.rules.program.week} of 21 · {isDeloadSession(session.rules.program)?"Deload — no rep-outs":"Rep-out progression"}</p>}</div><button className="quiet-button finish-button" onClick={()=>setPanel('finish')}>Finish <Flag size={16}/></button></div>
 <div className="training-layout"><aside className="workout-sidebar"><div className="section-heading"><h2>In this workout</h2><span>{session.plan.length}</span></div>{exerciseList()}{!session.rules.program&&<button className="add-exercise" onClick={()=>setPanel('picker')}><Plus size={18}/> Add exercise</button>}<div className="session-aside"><NotebookPen size={19}/><div><h3>Workout notes</h3><p>{session.notes||'Add a focus or constraint for today.'}</p><button onClick={editSession}>{session.notes?'Edit notes':'Add a note'} <ArrowUpRight size={14}/></button></div></div><div className="aside-foot"><ShieldCheck size={15}/> Your history, always saved.</div></aside>
 <div className="training-main"><section className="logger-card"><div className="exercise-heading"><div><div className="eyebrow">EXERCISE {String(session.plan.indexOf(variant.id)+1).padStart(2,'0')} <span>/ {String(session.plan.length).padStart(2,'0')}</span></div><button className="exercise-title" onClick={()=>setPanel('picker')}>{variant.name}<ChevronDown size={21}/></button><p className="equipment">{variant.equipment}</p>{cues?.length?<ul className="exercise-cues">{cues.map(c=><li key={c}>{c}</li>)}</ul>:null}</div><span className="equipment-icon"><Dumbbell size={23}/></span></div>
 {swappedFrom&&session.rules.program&&!session.rules.adaptation&&!session.rules.program.lifts.find(l=>l.variantId===variant.id)?.substitute&&<div className="swap-banner"><span>Swapped in {variant.name}.</span><button className="text-button" disabled={busy} onClick={makeDefault}>Make default for future {session.rules.program.workoutId.replace(/-/g,' ')} sessions</button><button className="icon-button" aria-label="Dismiss" onClick={()=>setSwappedFrom(null)}><X size={16}/></button></div>}
 <div className="previous-line"><History size={15}/><span>Last time</span><strong>{previousSets.length?previousSets.slice(0,3).map(s=>`${s.weight===0?'Bodyweight':s.weight+' lb'} × ${s.reps}`).join(' · '):'First time here'}</strong>{previous[0]?.createdAt===0&&<span className="seed-tag">Seeded</span>}</div>
 <div className="superset-bar" style={{padding:"12px 0",display:"grid",gap:10}}>{superset?<><div className="field-label" style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,margin:0}}>SUPERSET · {superset.indexOf(variant.id)+1} OF 2<button className="text-button" disabled={busy||!!unsaved} onClick={openSuperset}>Edit pairing</button></div><div style={{display:"flex",gap:8,flexWrap:"wrap"}}>{superset.map(id=><button key={id} className="quiet-button" style={{maxWidth:"100%",whiteSpace:"normal",textAlign:"left",minHeight:44,border:id===variant.id?"1px solid #194c3c":"1px solid #cdd7cf",padding:"8px 12px",borderRadius:10}} aria-pressed={id===variant.id} disabled={busy||!!unsaved} onClick={()=>{const v=data.variants.find(v=>v.id===id)!;const left=workoutSets.filter(s=>s.variantId===id&&s.side==='left'&&s.type==='working').length,right=workoutSets.filter(s=>s.variantId===id&&s.side==='right'&&s.type==='working').length;choose(id);if(v.unilateral)setSide(right<left?'right':'left');}}>{data.variants.find(v=>v.id===id)?.name}</button>)}</div><details><summary className="text-button">Superset options · auto-switch {autoSuperset?"on":"off"}</summary><label className="switch-field" style={{margin:"10px 0"}}>Switch after saving a set<Switch checked={autoSuperset} onCheckedChange={value=>{setAutoSuperset(value);localStorage.setItem('setwise-auto-superset',String(value));}}/></label><p className="small-copy muted">Each exercise keeps its own weight and rep target. Do both sides, log once, then switch exercises. Warmups stay on the same exercise.</p></details>{workoutSets.at(-1)&&superset.includes(workoutSets.at(-1)!.variantId)&&<button className="text-button" disabled={busy||!!unsaved} onClick={undoSupersetSet}><Undo2 size={15}/> Undo last saved set</button>}</>:<button className="text-button" disabled={busy||!!unsaved} onClick={openSuperset}>Pair with another exercise <Plus size={15}/></button>}</div>
 <div className={`recommendation ${rec.status==='pause'?'caution':''}`} aria-live="polite"><div className="recommendation-top"><span className="coach-badge"><Activity size={15}/> {rec.label}</span><span className="target-pill">{rec.program?(rec.repOut?`${rec.reps}+ rep-out target`:`${rec.min}${rec.min!==rec.max?"–"+rec.max:""} reps${rec.profile==='athletic'?' · RPE 7–8':(rec.profile==='main'||rec.profile==='auxiliary')&&rec.label==='Prescribed set'?' · 1–2 RIR':''}`):<>{rec.min}–{rec.max} reps · {rec.targetRir}{rec.targetRir===3?"+":""} RIR</>}</span></div><div className="recommendation-value">{rec.status==='pause'||rec.status==='complete'?rec.label:rec.weight===null?'Choose a starting load':rec.bodyweight?<>Bodyweight<span className="times">×</span>{rec.reps}<span> reps</span></>:<>{rec.weight}<span> lb</span><span className="times">×</span>{rec.reps}<span> reps</span></>}</div><details className="recommendation-details"><summary>Why this set?</summary><p>{rec.reason}</p></details></div>
 <div className="set-config"><Choice label="Set type" value={kind} onChange={s=>{setKind(s as SetType);if(recommend(variant,session,data.sets,activeSide,s as SetType).weight!==null)setDraft(null);}} items={Object.entries(typeLabels) as [string,string][]}/><span className="set-count">{count>=goal?"Target complete":`Set ${count+1} of ${goal}`}{variant.unilateral?" · Both sides":""}</span></div>
 <fieldset disabled={busy} className="entry-fields"><div className="counter-grid">{rec.bodyweight?<div className="counter"><div className="field-label">Weight<span>bodyweight</span></div><div className="counter-controls"><span className="bodyweight-value">Bodyweight</span></div></div>:<Counter key={variant.id+kind+'-weight'} label="Weight" value={weight} unit={`lb · ${variant.loadMode}`} step={variant.increment} onChange={v=>setDraft({weight:v,reps})}/>}<Counter key={variant.id+kind+'-reps'} label="Reps" value={reps} unit="completed" max={100} onChange={v=>setDraft({weight,reps:v})}/></div>
 {rec.measureUnit&&<div className="measure-fields">{perSide?perSide.map(p=><label className="form-field" key={p.side}>{metricById(p.metricId)?.name??p.side} ({p.unit})<input type="number" inputMode="decimal" step="1" min="0" value={measureBySide[p.side]===null?'':String(measureBySide[p.side])} placeholder="—" onChange={e=>{const n=Number(e.target.value);setMeasureBySide(m=>({...m,[p.side]:e.target.value!==''&&Number.isFinite(n)&&n>=0?n:null}));}}/></label>):<><label className="form-field">{rec.measureLabel??'Measure'}<input type="number" inputMode="decimal" step={rec.measureUnit==='s'?'0.01':'1'} min="0" value={measure===null?'':String(measure)} placeholder="—" onChange={e=>{const n=Number(e.target.value);setMeasure(e.target.value!==''&&Number.isFinite(n)&&n>=0?n:null);}}/></label>{rec.measureUnit==='s'&&<label className="form-field">Timing<Choice label="Timing method" value={measureTiming} onChange={v=>setMeasureTiming(v as 'hand'|'electronic')} items={[['hand','Hand-timed'],['electronic','Electronic']]}/></label>}</>}<label className="switch-field">Formal test<Switch checked={measureFormal} onCheckedChange={setMeasureFormal}/></label></div>}{!rec.program&&<><div className="rir-heading"><label>Reps in reserve <span>(RIR)</span></label><span>How many more?</span></div><Segments label="Reps in reserve" value={rir} onChange={setRir} items={[{id:'0',label:'0',hint:'Failure'},{id:'1',label:'1',hint:'Hard'},{id:'2',label:'2',hint:'Solid'},{id:'3',label:'3+',hint:'Easy'}]}/></>}{rec.program&&<p className="muted small-copy">{rec.repOut?'Final set: record all completed clean reps. Zero is valid if you could not complete a rep.':'Record the reps you completed. No RIR rating needed.'}</p>}
 <p className="muted small-copy">{variant.unilateral?"Do both sides before logging. Enter the weight and reps for each side once; the weight is not doubled.":""}</p><button className="log-button" onClick={log} disabled={!!unsaved||weight===null||reps===null||!Number.isInteger(reps)||(!rec.repOut&&reps<1)||busy||rec.status==='pause'||rec.status==='complete'}>{busy?<LoaderCircle className="spin" size={22}/>:<Plus size={23}/>}<span>{busy?'Saving set…':'Log Set'}</span><span className="log-side">{variant.unilateral?`L+R · ${count+1}/${goal}`:`${count+1}/${goal}`}</span></button></fieldset>
 <div className="log-footer"><button onClick={()=>setPanel('pain')}><NotebookPen size={15}/>{painSeverity||setNote?'Note added':'Pain or set note'}</button><span><CheckCheck size={15}/>{error?'Save not confirmed':lastSaved?'Saved to your history':'Saves after every set'}</span></div>
 {(rec.status==='complete'||rec.status==='pause')&&<button className="wide-button" onClick={nextExercise}>Continue workout <ArrowRight size={18}/></button>}
 </section>
 {contrastActive&&session&&<div className="contrast-card" role="status">{contrastRemaining>0?<><strong>Rest {contrastRemaining}s</strong><span> — then {contrastPairedName}</span><button className="text-button" onClick={()=>setRestSkipped(lastWorkoutSet!.id)}>Skip</button></>:<strong>Ready — switch to {contrastPairedName}</strong>}</div>}
 {session.rules.program&&!session.rules.adaptation&&<button className="wide-button" disabled={busy||!!unsaved} onClick={openStrengthAdjustment}>Switch to low-impact strength today</button>}
 {session.rules.adaptation&&<p className="muted small-copy">Low-impact strength today · program week held</p>}
 <button className="coach-strip" onClick={()=>setPanel('coach')}><span className="coach-strip-icon"><MessageCircle size={21}/></span><span><strong>Tell coach</strong><small>{session.rules.program?"Questions about today’s program?":"Feeling tired? Need to change the plan?"}</small></span><ArrowUpRight size={20}/></button>{ruleChips(session)}
 <section className="today-sets"><div className="section-heading"><h2>Sets this workout</h2><span>{currentSets.length} logged</span></div>{currentSets.length?setRows(currentSets,true):<div className="empty-sets"><span className="empty-dash">—</span><p>Your first set goes here.<br/><span>One set at a time.</span></p></div>}</section><button className="mobile-plan" onClick={()=>setPanel('picker')}>View workout · {session.plan.length} exercises <ChevronRight size={18}/></button>
 </div></div></>:<div className="welcome-card"><span className="large-icon"><CheckCheck size={32}/></span><p className="eyebrow">READY WHEN YOU ARE</p><h1>{data.sets.length>1?'Ready for your next workout.':'Let’s get a session in.'}</h1><p>{data.routine?'Your sets and progression are saved. Start your next workout below.':'Start with your own plan, exercises and starting weights.'}</p>{!data.routine&&<button className="log-button" onClick={()=>setTab('coach')}>Set up my plan</button>}{data.routine&&<label className="form-field">Workout from routine<Choice label="Routine workout" value={selectedWorkoutId} onChange={v=>{setWorkoutId(v);setVariantChoices({});}} items={data.routine.routine.workouts.map(w=>[w.id,w.name+(data.routine?.routine.program?' · Week '+programWeek(data.routine.routine,w.id,data.sessions):'')])}/></label>}{data.routine?.routine.program&&<p className="muted">{selectedWeek>21?"21-week cycle complete. Your history is saved.":`Week ${selectedWeek} of 21${selectedDeload?" · Deload — no rep-out sets":" · Final-set reps drive the next week"}`}</p>}{selectedTemplate?.exercises.filter(e=>(e.linkedVariants?.length??0)>0).map(e=><label className="form-field" key={e.variantId}>{data.variants.find(v=>v.id===e.variantId)?.name} variation<Choice label="Exercise variation" value={variantChoices[e.variantId]??e.variantId} onChange={v=>setVariantChoices(c=>({...c,[e.variantId]:v}))} items={[e.variantId,...(e.linkedVariants??[])].map(id=>[id,data.variants.find(v=>v.id===id)?.name??id] as [string,string])}/></label>)}<label className="form-field">Workout name<input value={sessionName} onChange={e=>setSessionName(e.target.value)}/></label><button className="log-button" onClick={start} disabled={busy||!data.variants.length||selectedWeek>21}><Plus/> Start workout</button></div>}
 </TabsContent>
 <TabsContent value="history"><div className="page-heading"><div><p className="eyebrow">THE WORK ADDS UP</p><h1>Training history</h1><p className="heading-meta">Every session. Every set.</p></div></div><div className="history-layout"><section className="panel-card"><div className="section-heading"><h2>Sessions</h2><span>{data.sessions.filter(s=>s.status!=='seed').length} workouts</span></div>{data.sessions.slice().sort((a,b)=>b.startedAt-a.startedAt).map(s=><button className={`history-session ${historyId===s.id?'active':''}`} key={s.id} onClick={()=>setHistoryId(s.id)}><span className="calendar-icon"><History size={22}/></span><span><strong>{s.name}</strong><small>{date(s.startedAt)} · {data.sets.filter(x=>x.sessionId===s.id).length} sets</small></span><span className="status-tag">{s.status==='seed'?'Imported':s.status==='active'?'In progress':data.sets.filter(x=>x.sessionId===s.id).length===0?'Finished · no sets logged':'Complete'}</span><ChevronRight size={17}/></button>)}</section><section className="panel-card"><div className="section-heading"><h2>{historySession?.name??'Progression'}</h2>{historySession&&<button className="text-button" onClick={()=>setHistoryId('')}>View progression</button>}</div>{historySession?<><p className="muted">{historySession.notes||'No workout notes.'}</p>{ruleChips(historySession)}{historySession.rules.program&&<p>Week {historySession.rules.program.week} of 21{isDeloadSession(historySession.rules.program)?" · Deload":""}</p>}{historySession.plan.map(id=>{const v=data.variants.find(v=>v.id===id),sets=data.sets.filter(s=>s.sessionId===historySession.id&&s.variantId===id).sort((a,b)=>a.createdAt-b.createdAt);return sets.length?<div key={id} className="history-exercise"><h3>{v?.name}</h3>{setRows(sets)}{historySession.rules.program?.lifts.filter(l=>l.variantId===id&&l.repOutTarget!==null).map(l=><p className="muted small-copy" key={id}>{(v?.unilateral?["left","right"]:["both"]).map(side=>`${side==="both"?"":side+": "}${liftOutcome(historySession,l,side as Side,data.sets).reason}`).join(" ")}</p>)}</div>:null;})}{!data.sets.some(s=>s.sessionId===historySession.id)&&<p className="muted">No sets logged yet.</p>}</>:<><Choice label="Progression exercise" value={historyVariant} onChange={setHistoryVariant} items={[["all","All exercises"],...data.variants.map(v=>[v.id,v.name] as [string,string])]}/><p className="muted small-copy">Recommendations are kept alongside the set that produced them.</p>{data.progressions.filter(p=>historyVariant==='all'||p.variantId===historyVariant).sort((a,b)=>b.createdAt-a.createdAt).map(p=>{const s=data.sets.find(s=>s.id===p.setId),v=data.variants.find(v=>v.id===p.variantId);return <div key={p.id} className="progression-row"><span className="progression-dot"/><div><small>{date(p.createdAt)} · {s?sideLabel(s.side):''}</small><h3>{v?.name}</h3><p>{s?weightLabel(s.weight,s.reps):'—'} <ArrowRight size={13}/> <strong>{p.recommendation.status==='ready'?weightLabel(p.recommendation.bodyweight?0:p.recommendation.weight,p.recommendation.reps):p.recommendation.label}</strong></p><small>{p.recommendation.reason}</small></div></div>;})}{!data.progressions.length&&<div className="empty-message"><Activity size={28}/><h3>Your next set starts the story.</h3><p>Log a set to see how your recommendations evolve.</p></div>}</>}</section></div></TabsContent>
 <TabsContent value="exercises"><div className="page-heading"><div><p className="eyebrow">YOUR EQUIPMENT, YOUR WAY</p><h1>Exercises</h1><p className="heading-meta">Variants keep their own targets and history.</p></div><button className="primary-small" onClick={()=>setPanel('new')}><Plus size={18}/> Add</button></div><ExerciseCatalog variants={data.variants} sets={data.sets} onEditTargets={v=>{setTargetVariant(v);setPanel('targets');}} onAddVariant={v=>{setForm({...form,exerciseId:v.exerciseId,baseName:'',name:'',equipment:v.equipment,unilateral:!!v.unilateral,loadMode:v.loadMode,increment:v.increment,minReps:v.minReps,maxReps:v.maxReps,defaultSets:v.defaultSets});setPanel('new');}}/></TabsContent>
 <TabsContent value="coach"><div className="page-heading"><div><p className="eyebrow">OPTIONAL HELP</p><h1>Your plan</h1><p className="heading-meta">A plan you can review. History you can trust.</p></div></div><PlanPanel key={data.account?.id} data={data} onSaved={d=>{setData(d);setDraft(null);setWorkoutId('');toast.success('Your plan is saved');}}/><details className="panel-card"><summary>Optional coach chat</summary><CoachPanel data={data} onSaved={d=>{setData(d);setDraft(null);}}/></details>{data.routine&&<SavedRoutineSection routine={data.routine.routine} variants={data.variants}/>}</TabsContent>
 <TabsContent value="performance">{performanceTab()}</TabsContent>
 </>}
 </Tabs>
 <Sheet open={!!panel} onOpenChange={open=>{if(!open){setPanel('');setSearch('');stopReordering();}}}><SheetContent side="bottom" className="bottom-sheet"><SheetHeader><SheetTitle>{({adapt:'Low-impact strength today',abort:'Discard this workout?',account:'Your account',supersets:'Superset pairing',install:'Setwise on your iPhone',picker:'Your workout',pain:'How did that feel?',coach:'Tell coach',session:'Workout notes',finish:'Finish your workout?',new:'Add an exercise variant',targets:'Exercise targets'} as Record<string,string>)[panel]}</SheetTitle><SheetDescription>{({adapt:'Choose exercises you already tolerate. Jumps and sprints are left out. This changes today only.',abort:'This removes this workout and its logged sets. Your program week and completed history stay unchanged.',account:'Private access for the two of you.',supersets:'Pair exercises for this workout. Your saved sets and progression stay unchanged.',install:'Keep your tracker one tap away.',picker:'Choose an exercise, or add one to today’s lineup.',pain:'Optional. This note will be saved with your next set.',coach:'Review a proposal before saving any changes.',session:'Keep your focus and context with this session.',finish:'Your sets and coaching history will stay saved.',new:'Use a new variant for a different machine, stance, or setup.',targets:'These defaults apply to future recommendations.'} as Record<string,string>)[panel]}</SheetDescription></SheetHeader><div className="sheet-body">
 {panel==='adapt'&&session&&<>
  <p className="muted small-copy">No rep-outs. Up to two controlled sets per exercise at a load you choose. Logged sets stay saved and your program week won’t advance.</p>
  <p className="field-label">Keep or skip today</p>
  {strengthOptions.filter(v=>session.plan.includes(v.id)||strengthIds.includes(v.id)).map(v=><label className="switch-field" key={v.id}>{v.name}<Switch aria-label={v.name} checked={strengthIds.includes(v.id)} onCheckedChange={keep=>setStrengthIds(ids=>keep?[...ids,v.id]:ids.filter(id=>id!==v.id))}/></label>)}
  <label className="form-field">Add a familiar strengthening exercise<Choice label="Add a strengthening exercise" value="none" onChange={id=>{if(id!=='none')setStrengthIds(ids=>[...new Set([...ids,id])]);}} items={[["none","Choose an exercise…"],...strengthOptions.filter(v=>!session.plan.includes(v.id)&&!strengthIds.includes(v.id)).map(v=>[v.id,v.name] as [string,string]) ]}/></label>
  <button className="log-button" disabled={busy||!!unsaved||!strengthIds.length||strengthIds.length>20} onClick={async()=>{const kept=session.plan.filter(id=>strengthIds.includes(id));const selectedIds=[...kept,...strengthIds.filter(id=>!kept.includes(id))];if(await mutate({action:'adapt_strength',sessionId:session.id,variantIds:selectedIds})){choose(selectedIds[0]);setSwappedFrom(null);toast.success('Today’s workout adjusted');}}}>Apply to today only <Check size={18}/></button>
 </>}
 {panel==='account'&&<AccountPanel/>}
 {panel==='install'&&<><ol className="install-steps"><li>Open this site in iPhone Safari.</li><li>Tap Share, then Add to Home Screen.</li><li>Keep Open as Web App enabled if shown, then tap Add.</li></ol><p className="muted">Your workouts are saved to your private database. An internet connection is needed to load and save them. You may need to sign in again when opening from the home screen.</p></>}
 {panel==='supersets'&&session&&variant&&<><h3>{variant.name}</h3><label className="form-field">Pair with<Choice label="Superset partner" value={pairDraft} onChange={setPairDraft} items={[["none","No superset"],...session.plan.filter(id=>id!==variant.id).map(id=>[id,data.variants.find(v=>v.id===id)?.name??id] as [string,string])]}/></label><p className="muted small-copy">This pairing applies to this workout and future sessions. An exercise can belong to one pair; choosing an already-paired partner replaces its old pairing.</p><button className="log-button" disabled={busy||!!unsaved} onClick={async()=>{const groups=pairBase.filter(p=>!p.includes(variant.id)&&(pairDraft==='none'||!p.includes(pairDraft)));if(pairDraft!=='none')groups.push([variant.id,pairDraft]);const d=await mutate({action:'supersets',sessionId:session.id,supersets:groups,expectedSupersets:pairBase});if(d){setPanel('');toast.success('Superset pairing saved');}}}>Save pairing <Check size={20}/></button></>}
 {panel==='picker'&&<><div className="sheet-actions"><button className="text-button" onClick={()=>reordering?stopReordering():setReordering(true)}>{reordering?'Done':'Reorder'}</button></div>{exerciseList(true)}</>}
 {panel==='pain'&&<><label className="form-field">Pain location<input value={painLocation} onChange={e=>setPainLocation(e.target.value)} placeholder="e.g. left knee" maxLength={100}/></label><div className="quick-prompts">{['Knee','Ankle','Achilles','Lower back','Hip'].map(t=><button key={t} onClick={()=>setPainLocation(`${activeSide==='both'?'':activeSide+' '}${t.toLowerCase()}`)}>{t}</button>)}</div><Counter label="Pain severity" unit="0–10" value={painSeverity} max={10} onChange={v=>setPainSeverity(v??0)}/><label className="form-field">Set note<textarea rows={2} value={setNote} onChange={e=>setSetNote(e.target.value)} placeholder="Technique, range of motion, anything useful…" maxLength={1000}/></label><button className="log-button" disabled={painSeverity>0&&!painLocation.trim()} onClick={()=>setPanel('')}><Check/> Keep with next set</button>{painSeverity>0&&<p className="muted small-copy">After saving this set, recommendations for this side will pause.</p>}</>}
 {panel==='coach'&&<CoachPanel data={data} onSaved={d=>{setData(d);setDraft(null);}}/>}
 {panel==='session'&&session&&<><label className="form-field">Workout name<input value={sessionName} onChange={e=>setSessionName(e.target.value)} maxLength={80}/></label><label className="form-field">Notes<textarea value={notes} onChange={e=>setNotes(e.target.value)} rows={4} placeholder="Focus, equipment changes, or context for today…" maxLength={4000}/></label>{ruleChips(session)}<button className="text-button" onClick={()=>setPanel('coach')}>Change workout constraints <ArrowUpRight size={16}/></button><button className="log-button" disabled={busy||!sessionName.trim()} onClick={async()=>{if(await mutate({action:'session',sessionId:session.id,name:sessionName,notes,plan:session.plan}))setPanel('');}}>Save notes <Check size={20}/></button></>}
 {panel==='abort'&&session&&<><p>{workoutSets.length} logged entries will be discarded. This cannot be undone.</p><button className="log-button" disabled={busy} onClick={async()=>{const d=await mutate({action:'abort',sessionId:session.id});if(d){rememberSet(null);pending.current=null;setDraft(null);setPanel('');setWorkoutId('');setHistoryId('');setTab('train');toast.success('Workout discarded. Program week unchanged.');}}}>Discard workout</button><button className="wide-button" disabled={busy} onClick={()=>setPanel('')}>Keep training</button></>}
 {panel==='finish'&&session&&<>{session.rules.program&&<p className="muted">{session.rules.adaptation?'Finishing saves this workout without advancing the program week.':'Finishing advances this workout by one program week if you logged a working set. Missing or modified rep-out sets hold that lift’s training max.'}</p>}<div className="finish-stats"><div><strong>{workoutSets.length}</strong><span>sets logged</span></div><div><strong>{new Set(workoutSets.map(s=>s.variantId)).size}</strong><span>exercises trained</span></div></div><button className="log-button" disabled={busy} onClick={async()=>{const d=await mutate({action:'finish',sessionId:session.id});if(d){setPanel('');setWorkoutId('');setHistoryId(session.id);toast.success('Workout saved. Nice work.');}}}><CheckCheck/> Finish & save</button><button className="wide-button" onClick={()=>setPanel('')}>Keep training</button><button className="wide-button" disabled={busy} onClick={()=>setPanel('abort')}>Abort workout without saving</button></>}
 {panel==='new'&&<form className="exercise-form" onSubmit={async e=>{e.preventDefault();const d=await mutate({action:'variant',id:newId(),...form,exerciseId:form.exerciseId==='new'?'':form.exerciseId});if(d){setPanel('');setTab('exercises');toast.success('Exercise variant saved');}}}><label className="form-field">Base exercise<Choice label="Base exercise" value={form.exerciseId} onChange={v=>setForm({...form,exerciseId:v})} items={[["new","New exercise"],...data.exercises.map(e=>[e.id,e.name] as [string,string])]}/></label>{form.exerciseId==='new'&&<label className="form-field">Base name<input required value={form.baseName} onChange={e=>setForm({...form,baseName:e.target.value})} placeholder="e.g. Split squat"/></label>}<label className="form-field">Variant name<input required value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="e.g. Rear-foot elevated dumbbell split squat"/></label><label className="form-field">Equipment<input required value={form.equipment} onChange={e=>setForm({...form,equipment:e.target.value})}/></label><label className="switch-field">Track left and right separately<Switch checked={form.unilateral} onCheckedChange={v=>setForm({...form,unilateral:v})}/></label><label className="form-field">Weight represents<Choice label="Weight representation" value={form.loadMode} onChange={v=>setForm({...form,loadMode:v})} items={['per dumbbell','total load','per leg','machine load'].map(v=>[v,v])}/></label><div className="form-grid">{(['minReps','maxReps','increment','defaultSets'] as const).map((key,i)=><label className="form-field" key={key}>{['Min reps','Max reps','lb increment','Working sets'][i]}<input required type="number" min={key==='increment'?.5:1} max={key==='defaultSets'?10:key==='increment'?100:50} step={key==='increment'?.5:1} value={form[key]} onChange={e=>setForm({...form,[key]:Number(e.target.value)})}/></label>)}</div><button className="log-button" disabled={busy}>Save exercise <Check size={20}/></button></form>}
 {panel==='targets'&&targetVariant&&<form onSubmit={async e=>{e.preventDefault();if(await mutate({action:'targets',variantId:targetVariant.id,increment:targetVariant.increment,minReps:targetVariant.minReps,maxReps:targetVariant.maxReps,defaultSets:targetVariant.defaultSets})){setDraft(null);setPanel('');toast.success('Targets updated');}}}><h3>{targetVariant.name}</h3><div className="form-grid">{(['minReps','maxReps','increment','defaultSets'] as const).map((key,i)=><label className="form-field" key={key}>{['Min reps','Max reps','lb increment','Working sets'][i]}<input required type="number" min={key==='increment'?.5:1} max={key==='defaultSets'?10:key==='increment'?100:50} step={key==='increment'?.5:1} value={targetVariant[key]} onChange={e=>setTargetVariant({...targetVariant,[key]:Number(e.target.value)})}/></label>)}</div><p className="small-copy muted">An active coach constraint takes priority over these defaults.</p><button className="log-button" disabled={busy}>Save targets <Check size={20}/></button></form>}
 {error&&<p role="alert" className="sheet-error">{error}</p>}
 </div></SheetContent></Sheet>
 </div>;
}
