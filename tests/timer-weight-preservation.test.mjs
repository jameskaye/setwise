// Regression tests for the Dec 20, 2026 "timer is up" weight wipe: when the
// workout deadline passed, recommend() short-circuited to a bare
// {status:'complete', label:'Time is up'} with weight:null and reps:min,
// before ever computing the lift's prescription. The client syncs the
// weight/reps entry fields from the recommendation, so expiry blanked the
// set weight (and reset reps) even though the stored session was intact.
// Time-up is an overlay on the prescription, not a replacement for it:
// status/label/reason change, weight/reps must carry through. The same
// contract applies to the skipped/pain pause overlays.
import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';

const temp=mkdtempSync(join(tmpdir(),'setwise-timer-'));
await build({entryPoints:['lib/coach.ts'],bundle:true,platform:'node',format:'esm',outfile:join(temp,'coach.mjs')});
const {recommend}=await import(pathToFileURL(join(temp,'coach.mjs')));

const NOW=1_800_000_000_000;
const past=NOW-1000,future=NOW+60000;

// Programmed athletic lift, Dec 20 shape: front squat 4x3 @ 205.
const fs={id:'program-front-squat',exerciseId:'ex-squat',name:'Front squat',equipment:'Barbell',unilateral:0,loadMode:'total load',increment:5,minReps:3,maxReps:3,defaultSets:4};
const fsLift={variantId:fs.id,profile:'athletic',sets:4,reps:3,maxReps:3,repOutTarget:null,intensity:0.8,trainingMax:{both:255},weight:{both:205},increment:5};
const progSession=(rules={})=>({id:'today',plan:[fs.id],rules:{program:{id:'cycle',workoutId:'lower-a',week:12,lifts:[fsLift]},...rules}});

// Non-programmed unilateral lift with history: 95x10 last time, range 8-12.
const ext={id:'extension',exerciseId:'ex-ext',name:'Single-leg leg extension',equipment:'Machine',unilateral:1,loadMode:'per leg',increment:5,minReps:8,maxReps:12,defaultSets:3};
const seed={id:'seed',variantId:'extension',sessionId:'prior',createdAt:0,weight:95,reps:10,rir:null,side:'unknown',type:'working',painLocation:'',painSeverity:0,note:''};
const freeSession=(rules={})=>({id:'today',plan:[ext.id],rules});

test('programmed lift: expiry preserves prescribed weight/reps, still blocks as time-up',()=>{
 const before=recommend(fs,progSession({deadline:future}),[],'both','working',NOW);
 assert.equal(before.status,'ready');assert.equal(before.weight,205);assert.equal(before.reps,3);
 const expired=recommend(fs,progSession({deadline:past}),[],'both','working',NOW);
 assert.equal(expired.status,'complete','logging stays blocked until resume');
 assert.equal(expired.label,'Time is up');
 assert.match(expired.reason,/Continue without timer/);
 assert.equal(expired.weight,205,'prescribed weight survives expiry');
 assert.equal(expired.reps,3,'prescribed reps survive expiry');
 // Resume (deadline cleared) restores the identical recommendation.
 const resumed=recommend(fs,progSession(),[],'both','working',NOW);
 assert.equal(resumed.status,'ready');assert.equal(resumed.weight,before.weight);assert.equal(resumed.reps,before.reps);
});

test('non-programmed lift with history: expiry preserves weight and reps, not null/min',()=>{
 const before=recommend(ext,freeSession({deadline:future}),[seed],'left','working',NOW);
 assert.equal(before.weight,95);assert.equal(before.reps,10);
 const expired=recommend(ext,freeSession({deadline:past}),[seed],'left','working',NOW);
 assert.equal(expired.status,'complete');assert.equal(expired.label,'Time is up');
 assert.equal(expired.weight,95);assert.equal(expired.reps,10,'reps do not reset to the range minimum');
});

test('unilateral both-sides recommendation preserves weight past deadline',()=>{
 const expired=recommend(ext,freeSession({deadline:past}),[seed],'both','working',NOW);
 assert.equal(expired.status,'complete');assert.equal(expired.weight,95);assert.equal(expired.reps,10);
});

test('warmup and backoff weights survive expiry',()=>{
 const warm=recommend(fs,progSession({deadline:past}),[],'both','warmup',NOW);
 assert.equal(warm.status,'complete');assert.equal(warm.weight,115,'55% warmup load preserved');
 const backoff=recommend(ext,freeSession({deadline:past}),[seed],'left','backoff',NOW);
 assert.equal(backoff.status,'complete');assert.equal(backoff.weight,85);assert.equal(backoff.reps,12);
});

test('genuinely new lift past deadline invents no weight',()=>{
 const fresh={...ext,id:'brand-new'};
 const expired=recommend(fresh,{id:'today',plan:[fresh.id],rules:{deadline:past}},[],'left','working',NOW);
 assert.equal(expired.status,'complete');assert.equal(expired.label,'Time is up');
 assert.equal(expired.weight,null,'nothing was set, nothing is invented');
});

test('skipped and pain pauses preserve the set weight instead of blanking it',()=>{
 const skipped=recommend(ext,freeSession({skipped:[ext.id]}),[seed],'left','working',NOW);
 assert.equal(skipped.status,'pause');assert.equal(skipped.weight,95);assert.equal(skipped.reps,10);
 const painSet={...seed,id:'pain',sessionId:'today',side:'left',createdAt:100,painLocation:'left knee',painSeverity:2};
 const pain=recommend(ext,freeSession(),[seed,painSet],'left','working',NOW);
 assert.equal(pain.status,'pause');assert.equal(pain.weight,95);
});

// ---- Rendered-UI tests (SSR): the entry fields themselves ----
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';

const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({appType:'custom',configFile:false,root,resolve:{alias:{'@':root}},server:{middlewareMode:true}});
test.after(async()=>{await vite.close();rmSync(temp,{recursive:true,force:true});});
const snapshot=(over={})=>({exercises:[],variants:[],sessions:[],sets:[],messages:[],progressions:[],...over});

test('expired timer screen keeps the prescribed weight in the entry field',async()=>{
 const {default:WorkoutApp}=await vite.ssrLoadModule('/app/workout-app.tsx');
 const active={id:'s1',name:'Lower A',startedAt:Date.now()-3600000,endedAt:null,status:'active',notes:'',plan:[fs.id],
  rules:{deadline:Date.now()-1000,program:{id:'cycle',workoutId:'lower-a',week:12,lifts:[fsLift]}}};
 const html=renderToStaticMarkup(React.createElement(WorkoutApp,{initialData:snapshot({variants:[fs],sessions:[active]})}));
 assert.match(html,/Time is up/);
 assert.match(html,/Continue without timer/);
 assert.match(html,/value="205"/,'weight entry still holds the prescribed 205 after expiry');
 assert.match(html,/value="3"/,'reps entry still holds the prescribed 3 after expiry');
});

test('live timer screen shows the prescribed weight with no time-up state',async()=>{
 const {default:WorkoutApp}=await vite.ssrLoadModule('/app/workout-app.tsx');
 const active={id:'s1',name:'Lower A',startedAt:Date.now()-600000,endedAt:null,status:'active',notes:'',plan:[fs.id],
  rules:{deadline:Date.now()+600000,program:{id:'cycle',workoutId:'lower-a',week:12,lifts:[fsLift]}}};
 const html=renderToStaticMarkup(React.createElement(WorkoutApp,{initialData:snapshot({variants:[fs],sessions:[active]})}));
 assert.doesNotMatch(html,/Time is up/);
 assert.match(html,/value="205"/);
});
