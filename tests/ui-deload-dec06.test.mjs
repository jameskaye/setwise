// Regression tests for the Dec 6, 2026 Team C handover items fixed by Team B:
// (1) header deload labelling — the Train header, welcome card and history
// detail used isDeload(week) alone, so the athletic block's deload week
// (block week 5 = SBS week 15) was never labelled a deload; they now use
// isProgramDeloadWeek / isDeloadSession from lib/rtf.ts.
// (2) L5 surfacing — a finished session with 0 sets (e.g. Dec 3 Lower A,
// 2910f3ad) was tagged "Complete" like a real workout; it now reads
// "Finished · no sets logged" and is still listed, never deleted.
import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const temp=mkdtempSync(join(tmpdir(),'setwise-ui-deload-'));
const rtfBuild=await build({entryPoints:['lib/rtf.ts'],bundle:true,platform:'node',format:'esm',outfile:join(temp,'rtf.mjs')});
const {isDeload,isProgramDeloadWeek,isDeloadSession,programWeek}=await import(pathToFileURL(join(temp,'rtf.mjs')));

// ---- Rendered-UI tests (SSR) ----
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({appType:'custom',configFile:false,root,resolve:{alias:{'@':root}},server:{middlewareMode:true}});
test.after(async()=>{await vite.close();rmSync(temp,{recursive:true,force:true});});

const v=(id,name,extra={})=>({id,exerciseId:'ex-'+id,name,equipment:'Barbell',unilateral:0,loadMode:'total load',increment:5,minReps:3,maxReps:3,defaultSets:4,...extra});
const mkSet=(id,variantId,weight,reps,createdAt,sessionId='s1')=>({id,variantId,sessionId,createdAt,weight,reps,rir:2,side:'both',type:'working',painLocation:'',painSeverity:0,note:'',suggestedWeight:null,suggestedReps:null});
const snapshot=(over={})=>({exercises:[],variants:[],sessions:[],sets:[],messages:[],progressions:[],...over});

// Production-shaped routine: the 8-week soccer block starts at SBS week 11
// and deloads at block week 5, i.e. SBS week 15 (15 % 7 = 1, not an SBS
// deload week).
const routineObj={
  name:'Research template',notes:'',constraints:[],
  program:{id:'cycle',athleticBlock:{startWeek:11,length:8,deloadWeek:5},lifts:[
    {workoutId:'lower-a',variantId:'program-front-squat',profile:'athletic',trainingMax:255,intensity:0.8},
  ]},
  workouts:[{id:'lower-a',name:'Lower A',notes:'',timeLimitMinutes:null,
    exercises:[{variantId:'program-front-squat',sets:4,minReps:3,maxReps:3,targetRir:0}]}],
};
const routineRev={revision:1,requestId:'r1',createdAt:1,reason:'test',routine:routineObj};
// Finished, advancing sessions for weeks 1..n of Lower A.
const finishedWeeks=(n)=>Array.from({length:n},(_,i)=>({id:'fin-'+(i+1),name:'Lower A',
  startedAt:1000*(i+1),endedAt:1000*(i+1)+3600000,status:'finished',notes:'',plan:['program-front-squat'],
  rules:{program:{id:'cycle',workoutId:'lower-a',week:i+1,advance:true,lifts:[]}}}));

// isDeload alone misses the block deload: week 15 is the case that proves
// the welcome card needs isProgramDeloadWeek.
test('deload helpers: week 15 is a block deload, not an SBS deload',()=>{
  assert.equal(isDeload(15),false,'15 % 7 = 1, so isDeload(15) is false');
  assert.equal(isDeload(14),true,'week 14 is an SBS deload week');
  assert.equal(isProgramDeloadWeek(routineObj,'lower-a',finishedWeeks(14)),true,'14 finished weeks -> upcoming week 15, block deload');
  assert.equal(isProgramDeloadWeek(routineObj,'lower-a',finishedWeeks(13)),true,'13 finished weeks -> upcoming week 14, SBS deload');
  assert.equal(isProgramDeloadWeek(routineObj,'lower-a',finishedWeeks(9)),false,'9 finished weeks -> upcoming week 10, no deload');
  assert.equal(programWeek(routineObj,'lower-a',finishedWeeks(14)),15);
});

// A frozen program session is a deload when any lift is flagged isDeload,
// even on a non-SBS week; a week-15 session with no flagged lift is not.
test('deload helpers: isDeloadSession reads the frozen lifts',()=>{
  const lift=(isDeload)=>({variantId:'program-front-squat',profile:'athletic',sets:4,reps:3,maxReps:3,repOutTarget:null,intensity:0.8,trainingMax:{},weight:{both:195},increment:5,isDeload});
  assert.equal(isDeloadSession({week:15,lifts:[lift(true)]}),true);
  assert.equal(isDeloadSession({week:15,lifts:[lift(false)]}),false);
  assert.equal(isDeloadSession({week:14,lifts:[lift(false)]}),true,'SBS deload week still counts');
  assert.equal(isDeloadSession({week:10,lifts:[lift(false)]}),false);
});

// Welcome card: with 14 finished advancing weeks the next Lower A is SBS
// week 15 — the block deload — and must be labelled as such. On the old
// code the card read "Final-set reps drive the next week".
test('welcome card labels block week 5 (SBS week 15) a deload',async()=>{
  const {default:WorkoutApp}=await vite.ssrLoadModule('/app/workout-app.tsx');
  const fs=v('program-front-squat','Front squat');
  const html=renderToStaticMarkup(React.createElement(WorkoutApp,{initialData:snapshot({
    variants:[fs],sessions:finishedWeeks(14),routine:routineRev})})); 
  assert.match(html,/Week 15 of 21 · Deload — no rep-out sets/);
  assert.doesNotMatch(html,/Final-set reps drive the next week/);
});

// Guards: an SBS deload week (14) still labels, and a normal week (10)
// still shows the rep-out line.
test('welcome card still labels SBS deload weeks and normal weeks',async()=>{
  const {default:WorkoutApp}=await vite.ssrLoadModule('/app/workout-app.tsx');
  const fs=v('program-front-squat','Front squat');
  let html=renderToStaticMarkup(React.createElement(WorkoutApp,{initialData:snapshot({
    variants:[fs],sessions:finishedWeeks(13),routine:routineRev})}));
  assert.match(html,/Week 14 of 21 · Deload — no rep-out sets/);
  html=renderToStaticMarkup(React.createElement(WorkoutApp,{initialData:snapshot({
    variants:[fs],sessions:finishedWeeks(9),routine:routineRev})}));
  assert.match(html,/Week 10 of 21 · Final-set reps drive the next week/);
  assert.doesNotMatch(html,/Deload — no rep-out sets/);
});

// In-session header: an active week-15 session whose lifts are flagged
// isDeload must read DELOAD, not REP-OUT PROGRAM. On the old code the
// eyebrow read "WEEK 15 OF 21 · REP-OUT PROGRAM".
test('in-session header labels a week-15 block-deload session',async()=>{
  const {default:WorkoutApp}=await vite.ssrLoadModule('/app/workout-app.tsx');
  const fs=v('program-front-squat','Front squat');
  const now=Date.now();
  const lift={variantId:'program-front-squat',profile:'athletic',sets:4,reps:3,maxReps:3,repOutTarget:null,intensity:0.8,trainingMax:{},weight:{both:195},increment:5,isDeload:true};
  const session={id:'s1',name:'Lower A',startedAt:now-60000,endedAt:null,status:'active',notes:'',plan:['program-front-squat'],
    rules:{program:{id:'cycle',workoutId:'lower-a',week:15,advance:true,lifts:[lift]}}};
  const html=renderToStaticMarkup(React.createElement(WorkoutApp,{initialData:snapshot({
    variants:[fs],sessions:[session],routine:routineRev})}));
  assert.match(html,/WEEK 15 OF 21 · DELOAD/);
  assert.match(html,/Deload — no rep-outs/);
  assert.doesNotMatch(html,/REP-OUT PROGRAM/);
});

// Guard: a normal active week-10 session still reads REP-OUT PROGRAM.
test('in-session header still reads rep-out program on a normal week',async()=>{
  const {default:WorkoutApp}=await vite.ssrLoadModule('/app/workout-app.tsx');
  const fs=v('program-front-squat','Front squat');
  const now=Date.now();
  const lift={variantId:'program-front-squat',profile:'athletic',sets:4,reps:3,maxReps:3,repOutTarget:null,intensity:0.8,trainingMax:{},weight:{both:205},increment:5,isDeload:false};
  const session={id:'s1',name:'Lower A',startedAt:now-60000,endedAt:null,status:'active',notes:'',plan:['program-front-squat'],
    rules:{program:{id:'cycle',workoutId:'lower-a',week:10,advance:true,lifts:[lift]}}};
  const html=renderToStaticMarkup(React.createElement(WorkoutApp,{initialData:snapshot({
    variants:[fs],sessions:[session],routine:routineRev})}));
  assert.match(html,/WEEK 10 OF 21 · REP-OUT PROGRAM/);
  assert.match(html,/Rep-out progression/);
});

// L5: session 2910f3ad (Dec 3 Lower A) finished with 0 sets and
// advance=false — it correctly does not count for progression, and it must
// NOT be deleted. But the History tab tagged it "Complete", so it read as
// a completed workout. It now reads "Finished · no sets logged", stays
// listed with its "0 sets" count, and a finished session with sets still
// reads "Complete".
test('L5: finished session with 0 sets reads "Finished · no sets logged"',async()=>{
  const {default:WorkoutApp}=await vite.ssrLoadModule('/app/workout-app.tsx');
  const fs=v('program-front-squat','Front squat');
  const now=Date.UTC(2026,11,3,18,0,0);
  const empty={id:'2910f3ad',name:'Lower A',startedAt:now,endedAt:now+3600000,status:'finished',notes:'',plan:['program-front-squat'],rules:{program:{id:'cycle',workoutId:'lower-a',week:10,advance:false,lifts:[]}}};
  const done={id:'other1',name:'Upper B',startedAt:now-86400000,endedAt:now-86400000+3600000,status:'finished',notes:'',plan:['program-front-squat'],rules:{program:{id:'cycle',workoutId:'lower-a',week:10,advance:true,lifts:[]}}};
  const html=renderToStaticMarkup(React.createElement(WorkoutApp,{initialData:snapshot({
    variants:[fs],sessions:[empty,done],routine:routineRev,
    sets:[mkSet('set1','program-front-squat',200,3,now-86400000,'other1')]}),initialTab:'history'}));
  assert.match(html,/Lower A/,'the empty session is still listed, not deleted');
  assert.match(html,/0 sets/,'its set count is still shown');
  assert.match(html,/Finished · no sets logged/);
  assert.match(html,/Complete/,'a finished session with sets still reads Complete');
  assert.equal((html.match(/Finished · no sets logged/g)??[]).length,1,'exactly one session carries the empty tag');
  assert.equal((html.match(/>Complete</g)??[]).length,1,'exactly one session carries the Complete tag');
});

test('swap screen shows the preserved effort even while the starting load is blank',async()=>{
 const {default:WorkoutApp}=await vite.ssrLoadModule('/app/workout-app.tsx');
 const db=v('db-rdl-variant','Dumbbell RDL',{minReps:8,maxReps:12,defaultSets:4,loadMode:'per dumbbell'});
 const active={id:'s1',name:'Lower day',startedAt:Date.now(),endedAt:null,status:'active',notes:'',plan:[db.id],
  prescriptions:[{variantId:db.id,sets:3,minReps:8,maxReps:12,targetRir:3}],
  rules:{program:{id:'cycle',workoutId:'lower-a',week:3,lifts:[{variantId:db.id,
   profile:'controlled',sets:3,reps:8,maxReps:12,repOutTarget:null,intensity:null,
   trainingMax:{},weight:{},increment:5,substitute:true}]}}};
 const html=renderToStaticMarkup(React.createElement(WorkoutApp,{initialData:snapshot({variants:[db],sessions:[active]})}));
 assert.match(html,/8–12 reps · 3\+ RIR/);
 assert.match(html,/Choose a starting load/);
 assert.match(html,/No RIR rating needed/);
 assert.match(html,/Set 1 of 3/);
});

test('expired training screen offers a timer override, not a generic next-exercise button',async()=>{
 const {default:WorkoutApp}=await vite.ssrLoadModule('/app/workout-app.tsx');
 const db=v('clock-rdl','Dumbbell RDL',{minReps:5,maxReps:8,defaultSets:3});
 const active={id:'s1',name:'Lower day',startedAt:Date.now()-3600000,endedAt:null,status:'active',notes:'',plan:[db.id],
  rules:{deadline:Date.now()-1000}};
 const html=renderToStaticMarkup(React.createElement(WorkoutApp,{initialData:snapshot({variants:[db],sessions:[active]})}));
 assert.match(html,/Time is up/);
 assert.match(html,/Continue without timer/);
 assert.doesNotMatch(html,/Continue workout/);
});
