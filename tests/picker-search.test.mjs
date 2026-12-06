import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {accountHarness} from './account-harness.mjs';

// Picker search (Dec 6, 2026): typing "Hammer curl" in the "Your workout"
// modal showed only the current lineup — no match, because no hammer curl
// variant existed, and no way to create one. The search itself is the
// extracted lib/picker-search.ts used by app/workout-app.tsx; the e2e
// tests below run the same create + swap API calls the picker's
// Create row and swap buttons make.
const temp=mkdtempSync(join(tmpdir(),'setwise-picker-'));
const pickerBuild=await build({entryPoints:['lib/picker-search.ts'],bundle:true,platform:'node',format:'esm',outfile:join(temp,'picker-search.mjs')});
const {searchPickerVariants,pickerCreateName}=await import(pathToFileURL(join(temp,'picker-search.mjs')));
const coachBuild=await build({entryPoints:['lib/coach.ts'],bundle:true,platform:'node',format:'esm',outfile:join(temp,'coach.mjs')});
const {recommend}=await import(pathToFileURL(join(temp,'coach.mjs')));
test.after(()=>rmSync(temp,{recursive:true,force:true}));

// Representative slice of the real catalog: Upper B plan members plus the
// curl family and other variants, with real production ids where they exist.
const v=(id,name,equipment,extra={})=>({id,exerciseId:'ex-'+id,name,equipment,unilateral:0,loadMode:'per dumbbell',increment:5,minReps:8,maxReps:12,defaultSets:3,...extra});
const variants=[
  v('seed-curl','Dumbbell curl','Dumbbells',{increment:2.5,minReps:10,maxReps:15}),
  v('seed-bench','Dumbbell bench press','Dumbbells + bench'),
  v('seed-row','Single-arm dumbbell row','Dumbbell + bench',{unilateral:1}),
  v('seed-lateral','Dumbbell lateral raise','Dumbbells',{increment:2.5,minReps:12,maxReps:20}),
  v('program-hammer-curl','Hammer curl','Dumbbells'),
  v('program-monkey-curl','MonkeyFoot single-leg hamstring curl','MonkeyFoot + dumbbell',{unilateral:1,increment:2.5,minReps:10,maxReps:15}),
  v('program-nordic-curl','Assisted Nordic hamstring curl','Nordic bench / partner + band'),
  v('seed-press','Leg press','Leg press machine',{loadMode:'machine load',increment:10,minReps:10,maxReps:15}),
  v('program-smith-bench','Smith bench press','Smith machine + bench',{loadMode:'total load'}),
];
// Upper B plan: bench, row, lateral, curl.
const plan=['seed-bench','seed-row','seed-lateral','seed-curl'];
const set=(id,variantId,weight,reps,createdAt)=>({id,variantId,sessionId:'prior',createdAt,weight,reps,rir:2,side:'both',type:'working',painLocation:'',painSeverity:0,note:'',suggestedWeight:null,suggestedReps:null});
const sets=[
  set('s1','program-monkey-curl',40,12,3000),
  set('s2','program-monkey-curl',40,10,2000),
  set('s3','program-nordic-curl',0,4,1000),
  set('s4','seed-bench',75,8,4000),
];
const names=(r)=>r.map(m=>m.v.name);

test('picker search: "Hammer curl" finds the hammer curl variant',()=>{
  const r=searchPickerVariants(variants,sets,plan,'Hammer curl');
  assert.deepEqual(names(r),['Hammer curl']);
  assert.equal(r[0].last,null,'no history yet for the new variant');
});

test('picker search: substring, case-insensitive, excludes the lineup',()=>{
  assert.deepEqual(names(searchPickerVariants(variants,sets,plan,'curl')),
    ['MonkeyFoot single-leg hamstring curl','Assisted Nordic hamstring curl','Hammer curl']);
  assert.deepEqual(names(searchPickerVariants(variants,sets,plan,'HAMMER')),['Hammer curl']);
  assert.deepEqual(names(searchPickerVariants(variants,sets,plan,'press')),
    ['Leg press','Smith bench press']);
  assert.deepEqual(names(searchPickerVariants(variants,sets,plan,'dumbbells')),
    ['Hammer curl'],'equipment substring; MonkeyFoot uses singular "dumbbell"');
  // In-plan Dumbbell curl never appears, even on an exact-name query.
  assert.deepEqual(names(searchPickerVariants(variants,sets,plan,'Dumbbell curl')),[]);
});

test('picker search: multi-word queries match as a phrase',()=>{
  assert.deepEqual(names(searchPickerVariants(variants,sets,plan,'smith bench')),['Smith bench press']);
  assert.deepEqual(names(searchPickerVariants(variants,sets,plan,'curl hammer')),[]);
});

test('picker search: history-first with "Last: X lb x Y", then name',()=>{
  const r=searchPickerVariants(variants,sets,plan,'curl');
  assert.equal(r[0].last,'40 lb × 12','most recent working set first');
  assert.equal(r[1].last,'Bodyweight × 4','a bodyweight set never reads "0 lb" (M9)');
  const all=searchPickerVariants(variants,sets,plan,'');
  assert.equal(all.length,variants.length-plan.length,'empty query lists the whole catalog minus the lineup');
  assert.equal(all[0].v.name,'MonkeyFoot single-leg hamstring curl','most recent history first');
  assert.ok(all.every(m=>!plan.includes(m.v.id)));
});

test('picker search: no match returns an empty list',()=>{
  assert.deepEqual(searchPickerVariants(variants,sets,plan,'kettlebell swing'),[]);
  assert.deepEqual(searchPickerVariants(variants,sets,plan,'   '),searchPickerVariants(variants,sets,plan,''));
});

test('picker create: offered only when the query matches nothing at all',()=>{
  const withoutHammer=variants.filter(x=>x.id!=='program-hammer-curl');
  assert.equal(pickerCreateName('Hammer curl',withoutHammer),'Hammer curl');
  assert.equal(pickerCreateName('  Hammer Curl  ',withoutHammer),'Hammer Curl','trims, keeps the typed casing');
  assert.equal(pickerCreateName('Hammer curl',variants),null,'already in the catalog');
  assert.equal(pickerCreateName('curl',variants),null,'substring matches exist');
  assert.equal(pickerCreateName('Dumbbell curl',variants),null,'exact name exists (in the lineup)');
  assert.equal(pickerCreateName('',variants),null);
  assert.equal(pickerCreateName('   ',variants),null);
  assert.equal(pickerCreateName('x'.repeat(101),variants),null,'over the 100-char variant name limit');
});

// Failure scenarios: the picker Create row can only send valid payloads,
// but the API must still refuse bad ones rather than creating junk.
test('e2e: invalid variant payloads are rejected', async ()=>{
  const h=await accountHarness();
  try{
    const cookie=(await h.login(h.loginKey)).headers.get('set-cookie').split(';')[0];
    const post=(a)=>h.call('/api/workout',cookie,a);
    const base={action:'variant',id:crypto.randomUUID(),exerciseId:'',baseName:'Biceps curl',name:'Bad Picker Variant',equipment:'Dumbbells',unilateral:false,loadMode:'per dumbbell',increment:5,minReps:8,maxReps:12,defaultSets:3};
    assert.equal((await post({...base,minReps:12,maxReps:8})).status,400,'min reps above max reps');
    assert.equal((await post({...base,name:'   '})).status,400,'blank name');
    assert.equal((await post({...base,loadMode:'per set'})).status,400,'unknown load mode');
    const ctx=await (await h.call('/api/workout',cookie)).json();
    assert.ok(!ctx.variants.some(v=>v.name==='Bad Picker Variant'),'nothing persisted');
  }finally{h.close();}
});

// End-to-end: the picker Create row's exact API sequence — create the
// variant with the picker defaults, then swap it in — against the real
// worker and store.
test('e2e: create-from-picker then swap in works (free workout)', async ()=>{
  const h=await accountHarness();
  try{
    const cookie=(await h.login(h.loginKey)).headers.get('set-cookie').split(';')[0];
    const read=async()=>(await h.call('/api/workout',cookie)).json();
    const post=(a)=>h.call('/api/workout',cookie,a);
    const ctx=await read();
    const curl=ctx.variants.find(v=>v.name==='Dumbbell curl');
    assert.ok(curl,'seeded Dumbbell curl present');
    assert.ok(ctx.variants.some(v=>v.name==='Hammer curl'),'hammer curl seeded in the catalog');
    const hammer=ctx.variants.find(v=>v.name==='Hammer curl');
    assert.equal(hammer.equipment,'Dumbbells');
    assert.equal(hammer.loadMode,'per dumbbell');
    assert.equal(hammer.increment,5);
    assert.equal(hammer.minReps,8);assert.equal(hammer.maxReps,12);
    assert.equal(hammer.exerciseId,curl.exerciseId,'same Biceps curl base exercise');

    // A second, picker-created variant: same payload the Create row sends.
    const id=crypto.randomUUID();
    assert.equal((await post({action:'variant',id,exerciseId:curl.exerciseId,baseName:'',name:'Picker Hammer Curl',equipment:'Dumbbells',unilateral:false,loadMode:'per dumbbell',increment:5,minReps:8,maxReps:12,defaultSets:3})).status,200);
    // Duplicate name is refused by the picker (pickerCreateName), not the
    // API — verify the picker helper, not a server error, is the guard.
    assert.equal(pickerCreateName('Picker Hammer Curl',(await read()).variants),null);

    const sid=crypto.randomUUID();
    assert.equal((await post({action:'start',id:sid,name:'Picker day',plan:[curl.id]})).status,200);
    // Swap the dumbbell curl for the picker-created variant, as the
    // picker swap button does (force:true on the user's explicit command).
    assert.equal((await post({action:'swap_variant',sessionId:sid,from:curl.id,to:id,force:true})).status,200);
    const after=await read();
    const active=after.sessions.find(s=>s.status==='active');
    assert.deepEqual(active.plan,[id]);
    assert.equal(after.variants.find(v=>v.id===id).name,'Picker Hammer Curl');
    // No history for the brand-new variant: recommendation calibrates
    // from a familiar light load instead of failing or inventing one.
    const rec=recommend(after.variants.find(v=>v.id===id),active,after.sets,'both','working');
    assert.equal(rec.status,'calibrate');
    assert.equal((await post({action:'finish',sessionId:sid})).status,200);
  }finally{h.close();}
});

// End-to-end: in a program workout the swap calibrates from the new
// variant's own history (Dec 6 accessory fix), and a brand-new variant
// with no history keeps a sensible prescription instead of breaking.
test('e2e: program swap calibrates from the new variant own history', async ()=>{
  const h=await accountHarness();
  try{
    const cookie=(await h.login(h.loginKey)).headers.get('set-cookie').split(';')[0];
    const read=async()=>(await h.call('/api/workout',cookie)).json();
    const post=(a)=>h.call('/api/workout',cookie,a);
    const mk=(id,name)=>post({action:'variant',id,exerciseId:'',baseName:name,name,equipment:'Dumbbells',unilateral:false,loadMode:'per dumbbell',increment:5,minReps:8,maxReps:12,defaultSets:3});
    assert.equal((await mk('picker-curl','Picker DB Curl')).status,200);
    assert.equal((await mk('picker-hammer','Picker Hammer')).status,200);
    // History for the hammer variant only: 25 lb, in a finished session.
    let sid=crypto.randomUUID();
    assert.equal((await post({action:'start',id:sid,name:'History',plan:['picker-hammer']})).status,200);
    h.sql.prepare(`INSERT INTO sets (id,owner,session_id,variant_id,created_at,weight,reps,rir,side,type,pain_location,pain_severity,note,suggested_weight,suggested_reps) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(crypto.randomUUID(),'original-owner',sid,'picker-hammer',1,25,10,2,'both','working','',0,'',null,null);
    assert.equal((await post({action:'finish',sessionId:sid})).status,200);
    const routine={name:'Picker',notes:'',constraints:[],program:{id:'picker-cycle',lifts:[{workoutId:'picker-w',variantId:'picker-curl',profile:'accessory',startingWeight:40}]},workouts:[{id:'picker-w',name:'Picker day',notes:'',timeLimitMinutes:null,exercises:[{variantId:'picker-curl',sets:3,minReps:8,maxReps:12,targetRir:1}]}]};
    assert.equal((await post({action:'save_routine',requestId:crypto.randomUUID(),expectedRevision:0,reason:'picker e2e',routine})).status,200);
    sid=crypto.randomUUID();
    assert.equal((await post({action:'start',id:sid,name:'Picker day',plan:['picker-curl'],workoutId:'picker-w',expectedRoutineRevision:1})).status,200);
    let ctx=await read();
    assert.equal(ctx.sessions.find(s=>s.status==='active').rules.program.lifts[0].weight.both,40,'curl starts at 40');
    assert.equal((await post({action:'swap_variant',sessionId:sid,from:'picker-curl',to:'picker-hammer',force:true})).status,200);
    ctx=await read();
    const lift=ctx.sessions.find(s=>s.status==='active').rules.program.lifts.find(l=>l.variantId==='picker-hammer');
    assert.equal(lift.weight.both,25,'hammer calibrated from its own 25 lb history, not the curl 40 lb');
    assert.equal((await post({action:'finish',sessionId:sid})).status,200);
  }finally{h.close();}
});
