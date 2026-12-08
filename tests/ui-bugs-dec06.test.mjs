// Regression tests for the Dec 6, 2026 audit bugs fixed by Team B
// (frontend + metrics). Each test fails on the old code and passes on the
// new code; the stash check is in the commit notes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {accountHarness} from './account-harness.mjs';

const temp=mkdtempSync(join(tmpdir(),'setwise-ui-bugs-'));
const metricsBuild=await build({entryPoints:['lib/metrics.ts'],bundle:true,platform:'node',format:'esm',outfile:join(temp,'metrics.mjs')});
const {metricById,summarizeMetric,metricForVariant,perSideMetricsForVariant}=await import(pathToFileURL(join(temp,'metrics.mjs')));
const routineBuild=await build({entryPoints:['lib/routine.ts'],bundle:true,platform:'node',format:'esm',outfile:join(temp,'routine.mjs')});
const {reorderRoutineExercises,orderedRoutineWorkouts,describeLiftConfig}=await import(pathToFileURL(join(temp,'routine.mjs')));
const pickerBuild=await build({entryPoints:['lib/picker-search.ts'],bundle:true,platform:'node',format:'esm',outfile:join(temp,'picker-search.mjs')});
const {searchPickerVariants}=await import(pathToFileURL(join(temp,'picker-search.mjs')));
test.after(()=>rmSync(temp,{recursive:true,force:true}));

const fixture=JSON.parse(readFileSync(new URL('./fixtures/routine-research.json',import.meta.url),'utf8')).routine;

// L1: a 108-inch broad jump rendered as "8 ft 12 in" — inches never
// rolled over into feet (Math.round(v % 12) can be 12).
test('L1: broad-jump formatter rolls inches into feet',()=>{
  const fmt=metricById('broad-jump').format;
  assert.equal(fmt(108),'9 ft 0 in');
  assert.equal(fmt(107.5),'9 ft 0 in');
  assert.equal(fmt(107.4),'8 ft 11 in');
  assert.equal(fmt(96),'8 ft 0 in');
  assert.equal(fmt(100),'8 ft 4 in');
  assert.equal(fmt(0),'0 ft 0 in');
});

// L7: sessionBest was null whenever the latest attempt had no session
// (e.g. recorded from the Performance tab), even with attempts present.
test('L7: sessionBest is computed when attempts exist',()=>{
  const a=(id,sessionId,value,createdAt)=>({id,sessionId,setId:null,metricId:'broad-jump',createdAt,value,unit:'in',timingMethod:null,formal:false,side:'both',note:''});
  // Un-sessioned attempts form their own most-recent group.
  let s=summarizeMetric('broad-jump',[a('1',null,90,1000),a('2',null,100,2000)]);
  assert.equal(s.sessionBest,100);
  assert.equal(s.sessionBestAt,2000);
  assert.equal(s.lifetimeBest,100);
  // Latest session wins, even if an earlier session was better.
  s=summarizeMetric('broad-jump',[a('1','s1',100,1000),a('2','s2',95,2000),a('3','s2',98,3000)]);
  assert.equal(s.sessionBest,98);
  assert.equal(s.lifetimeBest,100);
  // Lower-is-better metrics take the minimum of the latest session.
  s=summarizeMetric('sprint-10m',[
    {id:'1',sessionId:'s1',setId:null,metricId:'sprint-10m',createdAt:1000,value:1.9,unit:'s',timingMethod:'hand',formal:true,side:'both',note:''},
    {id:'2',sessionId:'s2',setId:null,metricId:'sprint-10m',createdAt:2000,value:1.85,unit:'s',timingMethod:'hand',formal:false,side:'both',note:''},
    {id:'3',sessionId:'s2',setId:null,metricId:'sprint-10m',createdAt:3000,value:1.92,unit:'s',timingMethod:'hand',formal:false,side:'both',note:''},
  ]);
  assert.equal(s.sessionBest,1.85);
  // No attempts at all: still null, never a crash.
  s=summarizeMetric('broad-jump',[]);
  assert.equal(s.sessionBest,null);
  assert.equal(s.sessionBestAt,null);
});

// M8: skater bounds fed only the left lateral-bound metric; the right side
// never recorded anything, so the asymmetry was always one-sided.
test('M8: skater bounds map per side',()=>{
  assert.equal(metricForVariant('program-skater-bound','left').metricId,'lateral-bound-left');
  assert.equal(metricForVariant('program-skater-bound','right').metricId,'lateral-bound-right');
  // No side given: the old single-arg call keeps returning the left metric.
  assert.equal(metricForVariant('program-skater-bound').metricId,'lateral-bound-left');
  // Single-metric variants are unaffected by the side argument.
  assert.equal(metricForVariant('program-broad-jump','right').metricId,'broad-jump');
  assert.equal(metricForVariant('program-vertical-jump').metricId,'vertical-jump');
  assert.equal(metricForVariant('program-nope'),undefined);
  const sides=perSideMetricsForVariant('program-skater-bound');
  assert.deepEqual(sides.map(s=>s.side),['left','right']);
  assert.deepEqual(sides.map(s=>s.metricId),['lateral-bound-left','lateral-bound-right']);
  assert.equal(perSideMetricsForVariant('program-broad-jump'),null);
  assert.equal(perSideMetricsForVariant('program-nope'),null);
});

// L3 (lib): the Exercises tab search is the picker search — substring,
// case-insensitive, name/equipment, history-first with "Last: …".
test('L3: exercises-tab search matches the picker behaviour',()=>{
  const v=(id,name,equipment,extra={})=>({id,exerciseId:'ex-'+id,name,equipment,unilateral:0,loadMode:'per dumbbell',increment:5,minReps:8,maxReps:12,defaultSets:3,...extra});
  const variants=[
    v('bench','Dumbbell bench press','Dumbbells + bench'),
    v('hammer','Hammer curl','Dumbbells'),
    v('pullup','Pull-up','Pull-up bar'),
    v('press','Leg press','Leg press machine',{loadMode:'machine load',increment:10}),
  ];
  const s=(id,variantId,weight,reps,createdAt)=>({id,variantId,sessionId:'prior',createdAt,weight,reps,rir:2,side:'both',type:'working',painLocation:'',painSeverity:0,note:'',suggestedWeight:null,suggestedReps:null});
  const sets=[s('s1','hammer',35,10,3000),s('s2','bench',90,8,1000),s('s3','pullup',0,8,2000)];
  // Substring, case-insensitive, on name and equipment.
  assert.deepEqual(searchPickerVariants(variants,sets,[],'HAMMER').map(m=>m.v.id),['hammer']);
  assert.deepEqual(searchPickerVariants(variants,sets,[],'dumbbell').map(m=>m.v.id),['hammer','bench']);
  assert.deepEqual(searchPickerVariants(variants,sets,[],'press').map(m=>m.v.id),['bench','press']);
  // History-first: most recent working set first, with the Last label.
  const all=searchPickerVariants(variants,sets,[],'');
  assert.deepEqual(all.map(m=>m.v.id),['hammer','pullup','bench','press']);
  assert.equal(all.find(m=>m.v.id==='hammer').last,'35 lb × 10');
  // Bodyweight history never reads "0 lb".
  assert.equal(all.find(m=>m.v.id==='pullup').last,'Bodyweight × 8');
  // No match at all.
  assert.deepEqual(searchPickerVariants(variants,sets,[],'kettlebell'),[]);
});

// L4 (lib): the Plan tab rendered Fri before Thu and Sun before Sat —
// the stored routine lists upper-a first. Week order is Thu–Sun.
test('L4: plan workouts order Thu/Fri/Sat/Sun',()=>{
  const ordered=orderedRoutineWorkouts(fixture);
  assert.deepEqual(ordered.map(o=>o.workout.id),['lower-a','upper-a','lower-b','upper-b']);
  assert.deepEqual(ordered.map(o=>o.weekday),['Thu','Fri','Sat','Sun']);
  // Unknown workouts keep stored order after the known days.
  const extra={...fixture,workouts:[...fixture.workouts,{id:'bonus',name:'Bonus',notes:'',timeLimitMinutes:null,exercises:[{variantId:'program-pullup',sets:2,minReps:6,maxReps:8,targetRir:1}]}]};
  assert.deepEqual(orderedRoutineWorkouts(extra).map(o=>o.workout.id),['lower-a','upper-a','lower-b','upper-b','bonus']);
  assert.equal(orderedRoutineWorkouts(extra).at(-1).weekday,null);
});

// L4 (lib): linked variants carry their own program configs (e.g. Smith
// bench is auxiliary with a TM override of 230) — the tab hid them.
test('L4: linked-variant configs are describable',()=>{
  assert.equal(describeLiftConfig({workoutId:'upper-b',variantId:'program-smith-bench',profile:'auxiliary',trainingMaxOverride:230}),'auxiliary · TM override 230 lb');
  assert.equal(describeLiftConfig({workoutId:'upper-a',variantId:'program-barbell-bench',profile:'athletic',trainingMax:250,intensity:0.82}),'athletic · TM 250 lb · 82% intensity');
  assert.equal(describeLiftConfig({workoutId:'upper-b',variantId:'seed-bench',profile:'accessory',startingWeight:90}),'accessory · start 90 lb');
  assert.equal(describeLiftConfig({workoutId:'upper-b',variantId:'program-spanish-squat',profile:'isometric'}),'isometric');
});

// M4 (lib): reordering a session must also reorder the routine template,
// or the order never sticks for future sessions.
test('M4: reorderRoutineExercises reorders the template, not the session',()=>{
  const routine={name:'R',notes:'',constraints:[],workouts:[{id:'lb',name:'Lower B',notes:'',timeLimitMinutes:null,exercises:[
    {variantId:'a',sets:3,minReps:3,maxReps:3,targetRir:0},
    {variantId:'b',sets:3,minReps:3,maxReps:3,targetRir:0},
    {variantId:'c',sets:3,minReps:3,maxReps:3,targetRir:0},
  ]}]};
  const reordered=reorderRoutineExercises(routine,'lb',['b','a','c']);
  assert.deepEqual(reordered.workouts[0].exercises.map(e=>e.variantId),['b','a','c']);
  // The input routine is untouched.
  assert.deepEqual(routine.workouts[0].exercises.map(e=>e.variantId),['a','b','c']);
  // No change: the same routine comes back, so no save is needed.
  assert.equal(reorderRoutineExercises(routine,'lb',['a','b','c']),routine);
  // Unknown workout: nothing to reorder.
  assert.equal(reorderRoutineExercises(routine,'nope',['b','a']),null);
  // A swapped-in linked variation is not a template exercise: it is
  // ignored, and a swapped-out template exercise keeps its place.
  const swapped=reorderRoutineExercises(routine,'lb',['b','linked-new','a','c']);
  assert.deepEqual(swapped.workouts[0].exercises.map(e=>e.variantId),['b','a','c']);
});

// ---- Rendered-UI tests (SSR) ----
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({appType:'custom',configFile:false,root,resolve:{alias:{'@':root}},server:{middlewareMode:true}});
test.after(async()=>{await vite.close();});

const v=(id,name,extra={})=>({id,exerciseId:'ex-'+id,name,equipment:'Dumbbells',unilateral:0,loadMode:'per dumbbell',increment:5,minReps:8,maxReps:12,defaultSets:3,...extra});
const mkSet=(id,variantId,weight,reps,createdAt,sessionId='s1')=>({id,variantId,sessionId,createdAt,weight,reps,rir:2,side:'both',type:'working',painLocation:'',painSeverity:0,note:'',suggestedWeight:null,suggestedReps:null});
const snapshot=(over={})=>({exercises:[],variants:[],sessions:[],sets:[],messages:[],progressions:[],...over});

// L2: the contrast rest timer kept showing after the pair was finished.
test('L2: contrast timer hides once both pair exercises are done',async()=>{
  const {default:WorkoutApp}=await vite.ssrLoadModule('/app/workout-app.tsx');
  const squat=v('ex-squat','Front squat',{defaultSets:2,minReps:3,maxReps:3});
  const jump=v('ex-jump','Vertical jump',{defaultSets:2,minReps:3,maxReps:3});
  const now=Date.now();
  const session={id:'s1',name:'Lower A',startedAt:now-60000,endedAt:null,status:'active',notes:'',plan:['ex-squat','ex-jump'],rules:{contrast:{pair:['ex-squat','ex-jump'],restAfterFirst:60,restAfterSecond:120}}};
  const base=snapshot({variants:[squat,jump],sessions:[session]});
  // Only the squat is done: the timer still shows, pointing at the jumps.
  let html=renderToStaticMarkup(React.createElement(WorkoutApp,{initialData:{...base,sets:[
    mkSet('a1','ex-squat',100,3,now-50000),mkSet('a2','ex-squat',100,3,now-40000),
  ]}}));
  assert.match(html,/contrast-card/);
  assert.match(html,/Vertical jump/);
  // Both done: the timer is gone.
  html=renderToStaticMarkup(React.createElement(WorkoutApp,{initialData:{...base,sets:[
    mkSet('a1','ex-squat',100,3,now-50000),mkSet('a2','ex-squat',100,3,now-40000),
    mkSet('b1','ex-jump',0,3,now-30000),mkSet('b2','ex-jump',0,3,now-20000),
  ]}}));
  assert.doesNotMatch(html,/contrast-card/);
});

// M9: history showed "0 lb × n" for bodyweight exercises.
test('M9: history shows Bodyweight, never 0 lb, for bodyweight sets',async()=>{
  const {default:WorkoutApp}=await vite.ssrLoadModule('/app/workout-app.tsx');
  const now=Date.now();
  const pullup=v('ex-pullup','Pull-up',{equipment:'Pull-up bar'});
  const data=snapshot({
    variants:[pullup],
    sessions:[{id:'s1',name:'Upper B',startedAt:now-86400000,endedAt:now-86000000,status:'finished',notes:'',plan:['ex-pullup'],rules:{}}],
    sets:[mkSet('set1','ex-pullup',0,8,now-86400000)],
    progressions:[{id:'p1',sessionId:'s1',setId:'set1',variantId:'ex-pullup',createdAt:now-86400000,recommendation:{program:false,bodyweight:true,weight:0,reps:8,min:6,max:8,targetRir:0,reason:'Bodyweight work.',status:'ready',label:'Next set'}}],
  });
  const html=renderToStaticMarkup(React.createElement(WorkoutApp,{initialData:data,initialTab:'history'}));
  assert.match(html,/Bodyweight × 8/);
  assert.doesNotMatch(html,/0 lb × 8/);
});

// L7 (UI): the Performance tab never showed the session best at all; it
// now shows it, with a dash when there is none — never a crash or a gap.
test('L7: performance tab shows the session best, dash when null',async()=>{
  const {default:WorkoutApp}=await vite.ssrLoadModule('/app/workout-app.tsx');
  const summary=(over={})=>({metricId:'broad-jump',attempts:2,lifetimeBest:108,lifetimeBestAt:2000,sessionBest:null,sessionBestAt:null,baseline:96,baselineAt:1000,latestFormal:96,latestFormalAt:1000,improvement:null,improvementPct:null,latest:108,latestAt:2000,...over});
  const data=snapshot({variants:[v('ex-bench','Dumbbell bench press')],metricSummaries:[summary()]});
  let html=renderToStaticMarkup(React.createElement(WorkoutApp,{initialData:data,initialTab:'performance'}));
  assert.match(html,/Session best: <strong>—<\/strong>/);
  html=renderToStaticMarkup(React.createElement(WorkoutApp,{initialData:{...data,metricSummaries:[summary({sessionBest:108,sessionBestAt:2000})]},initialTab:'performance'}));
  assert.match(html,/Session best: <strong>9 ft 0 in<\/strong>/);
});

// M8 (UI): skater bounds get a left and a right measure input, not one
// shared "Best bound distance" that only ever fed the left metric.
test('M8: skater bounds show per-side measure inputs',async()=>{
  const {default:WorkoutApp}=await vite.ssrLoadModule('/app/workout-app.tsx');
  const now=Date.now();
  const skater=v('program-skater-bound','Lateral skater bound',{unilateral:1,defaultSets:2,minReps:3,maxReps:3,loadMode:'total load'});
  const session={id:'s1',name:'Lower B',startedAt:now-60000,endedAt:null,status:'active',notes:'',plan:['program-skater-bound'],rules:{program:{id:'cycle',workoutId:'lb',week:1,lifts:[{variantId:'program-skater-bound',profile:'plyometric',sets:2,reps:3,maxReps:3,repOutTarget:null,intensity:null,trainingMax:{},weight:{both:0},increment:5,isDeload:false}]}}};
  const html=renderToStaticMarkup(React.createElement(WorkoutApp,{initialData:snapshot({variants:[skater],sessions:[session]})}));
  assert.match(html,/Left lateral bound \(in\)/);
  assert.match(html,/Right lateral bound \(in\)/);
  assert.doesNotMatch(html,/Best bound distance \(in\)/);
});

// L3 (UI): the Exercises tab has a search box; a query filters to matches
// with their last-performance line.
test('L3: exercises tab search filters the catalog',async()=>{
  const {ExerciseCatalog}=await vite.ssrLoadModule('/app/workout-app.tsx');
  const variants=[
    v('bench','Dumbbell bench press','Dumbbells + bench'),
    v('hammer','Hammer curl','Dumbbells'),
    v('pullup','Pull-up','Pull-up bar'),
    v('press','Leg press','Leg press machine',{loadMode:'machine load',increment:10}),
  ];
  const sets=[
    mkSet('s1','hammer',35,10,3000,'prior'),
    mkSet('s2','bench',90,8,1000,'prior'),
    mkSet('s3','pullup',0,8,2000,'prior'),
  ];
  const render=q=>renderToStaticMarkup(React.createElement(ExerciseCatalog,{variants,sets,initialQuery:q,onEditTargets:()=>{},onAddVariant:()=>{}}));
  let html=render('hammer');
  assert.match(html,/Hammer curl/);
  assert.match(html,/Last: 35 lb × 10/);
  assert.doesNotMatch(html,/Dumbbell bench press/);
  html=render('pull');
  assert.match(html,/Pull-up/);
  assert.match(html,/Last: Bodyweight × 8/);
  html=render('kettlebell');
  assert.match(html,/No matches for “kettlebell”/);
  html=render('');
  assert.match(html,/aria-label="Search exercises"/);
  for(const name of ['Dumbbell bench press','Hammer curl','Pull-up','Leg press'])assert.match(html,new RegExp(name));
});

// L4 (UI): the Plan tab shows the week Thu–Sun with the linked variants'
// own program configs — and no contrast pairs, now that the contrast
// pairing is nixed (jumps follow the heavy lift as a sequential block).
test('L4: plan tab orders Thu–Sun and shows linked configs, no contrast',async()=>{
  const {SavedRoutineSection}=await vite.ssrLoadModule('/app/workout-app.tsx');
  const names={'program-barbell-bench':'Barbell bench press','program-plyo-pushup':'Plyometric push-up','program-front-squat':'Front squat','program-vertical-jump':'Vertical jump','program-barbell-rdl':'Barbell RDL','program-nordic-curl':'Nordic curl','program-copenhagen':'Copenhagen','program-single-leg-slant-calf':'Single-leg slant calf raise','program-pendlay-row':'Pendlay row','program-incline-db-press':'Incline dumbbell press','program-dead-bug':'Dead bug','program-accel-sprint':'Acceleration sprint','program-cod-drill':'COD drill','program-trap-bar-jump':'Trap-bar jump','program-broad-jump':'Broad jump','program-skater-bound':'Skater bound','program-bulgarian-split-squat':'Bulgarian split squat','program-lateral-lunge':'Lateral lunge','program-single-leg-balance':'Single-leg balance','program-smith-bench':'Smith bench press','program-smith-row':'Smith row','program-smith-shoulder-press':'Smith shoulder press','program-barbell-overhead-press':'Barbell overhead press','program-pullup':'Pull-up','program-spanish-squat':'Spanish squat','program-reverse-crunch':'Reverse crunch','seed-8c4d608fb9d28bfbf4038cca-bench':'Dumbbell bench press','seed-8c4d608fb9d28bfbf4038cca-row':'Single-arm dumbbell row','seed-8c4d608fb9d28bfbf4038cca-lateral':'Dumbbell lateral raise','seed-8c4d608fb9d28bfbf4038cca-curl':'Dumbbell curl'};
  const ids=new Set();
  fixture.workouts.forEach(w=>w.exercises.forEach(e=>{ids.add(e.variantId);(e.linkedVariants??[]).forEach(id=>ids.add(id));}));
  const variants=[...ids].map(id=>v(id,names[id]??id));
  const html=renderToStaticMarkup(React.createElement(SavedRoutineSection,{routine:fixture,variants}));
  const at=s=>html.indexOf(s);
  assert.ok(at('Thu ·')>-1&&at('Thu ·')<at('Fri ·')&&at('Fri ·')<at('Sat ·')&&at('Sat ·')<at('Sun ·'),'week order Thu, Fri, Sat, Sun');
  assert.doesNotMatch(html,/Contrast:/,'no contrast pairs shown now the pairing is nixed');
  assert.match(html,/Superset: Dumbbell lateral raise ↔ Dead bug/,'the remaining Friday superset still shows');
  assert.match(html,/Linked: Smith bench press — auxiliary · TM override 230 lb/);
  assert.match(html,/Linked: Smith row — auxiliary · TM override 180 lb/);
  assert.match(html,/Linked: Barbell overhead press — main · TM 160 lb/);
});

// M7: the plan editor only offered main/auxiliary/accessory/controlled,
// so an athletic lift rendered with no progression selected — and touching
// the select silently converted it. All eight profiles are now offered,
// with the right fields for each.
test('M7: plan editor represents athletic profiles',async()=>{
  const {PlanPanel}=await vite.ssrLoadModule('/components/plan-panel.tsx');
  const ids=new Set();
  fixture.workouts.forEach(w=>w.exercises.forEach(e=>{ids.add(e.variantId);(e.linkedVariants??[]).forEach(id=>ids.add(id));}));
  const variants=[...ids].map(id=>v(id,id));
  const data=snapshot({variants,routine:null});
  const html=renderToStaticMarkup(React.createElement(PlanPanel,{data,onSaved:()=>{},initialDraft:fixture}));
  for(const p of ['athletic','plyometric','sprint','isometric'])assert.match(html,new RegExp(`<option value="${p}" selected`),'profile '+p+' is selected where it applies');
  assert.match(html,/Intensity \(fraction of training max\)/);
  assert.match(html,/value="0\.82"/);
  assert.match(html,/value="250"/);
  assert.match(html,/Bodyweight — no starting weight/);
});

// M4 (e2e): the reorder the lifter makes mid-workout must reach the
// routine template, so the next session starts in the new order. This runs
// the same two calls the frontend's endDrag makes: session reorder, then
// save_routine with the reordered template.
test('M4: reordered template drives the next session',async()=>{
  const h=await accountHarness();
  try{
    const cookie=(await h.login(h.loginKey)).headers.get('set-cookie').split(';')[0];
    const post=a=>h.call('/api/workout',cookie,a);
    const read=async()=>(await h.call('/api/workout',cookie)).json();
    const mk=(id,name)=>post({action:'variant',id,exerciseId:'',baseName:name,name,equipment:'Dumbbells',unilateral:false,loadMode:'per dumbbell',increment:5,minReps:8,maxReps:12,defaultSets:3});
    for(const [id,name] of [['va','Alpha'],['vb','Beta'],['vc','Gamma']])assert.equal((await mk(id,name)).status,200);
    const routine={name:'Reorder test',notes:'',constraints:[],workouts:[{id:'w1',name:'Workout 1',notes:'',timeLimitMinutes:null,exercises:[
      {variantId:'va',sets:3,minReps:8,maxReps:12,targetRir:2},
      {variantId:'vb',sets:3,minReps:8,maxReps:12,targetRir:2},
      {variantId:'vc',sets:3,minReps:8,maxReps:12,targetRir:2}]}]};
    assert.equal((await post({action:'save_routine',requestId:crypto.randomUUID(),expectedRevision:0,reason:'m4 e2e',routine})).status,200);
    const sid=crypto.randomUUID();
    assert.equal((await post({action:'start',id:sid,name:'Workout 1',plan:['va','vb','vc'],workoutId:'w1',expectedRoutineRevision:1})).status,200);
    let ctx=await read();
    assert.deepEqual(ctx.sessions.find(s=>s.id===sid).plan,['va','vb','vc']);
    assert.equal((await post({action:'session',sessionId:sid,name:'Workout 1',notes:'',plan:['vb','va','vc']})).status,200);
    ctx=await read();
    const reordered=reorderRoutineExercises(ctx.routine.routine,'w1',['vb','va','vc']);
    assert.notEqual(reordered,ctx.routine.routine);
    assert.equal((await post({action:'save_routine',requestId:crypto.randomUUID(),expectedRevision:ctx.routine.revision,reason:'Reordered w1 exercises',routine:reordered})).status,200);
    assert.equal((await post({action:'finish',sessionId:sid})).status,200);
    const sid2=crypto.randomUUID();
    assert.equal((await post({action:'start',id:sid2,name:'Workout 1',plan:['vb','va','vc'],workoutId:'w1',expectedRoutineRevision:2})).status,200);
    ctx=await read();
    assert.deepEqual(ctx.sessions.find(s=>s.id===sid2).plan,['vb','va','vc']);
    assert.deepEqual(ctx.routine.routine.workouts[0].exercises.map(e=>e.variantId),['vb','va','vc']);
  }finally{h.close();}
});
