import test from 'node:test';
import assert from 'node:assert/strict';
import {accountHarness} from './account-harness.mjs';

test('front-squat swap uses the unilateral exercise targets and does not relabel prior sets',async()=>{
 const h=await accountHarness();
 try{
  const {post,read,log}=await setup(h);
  const old=(await read()).sessions.find(s=>s.id==='heavy').rules.program.lifts.find(l=>l.variantId==='front');
  assert.equal(old.reps,3);
  await log('front-set','front',old.weight.both,3);
  const result=await post({action:'swap_variant',sessionId:'heavy',from:'front',to:'single',force:true});
  assert.equal(result.status,200);
  const state=await read(),s=state.sessions.find(s=>s.id==='heavy');
  const got=s.rules.program.lifts.find(l=>l.variantId==='single');
  assert.deepEqual([got.reps,got.maxReps,got.sets,got.profile],[8,12,3,'controlled']);
  assert.deepEqual(got.weight,{});
  assert.deepEqual(got.trainingMax,{});
  assert.equal(got.repOutTarget,null);
  assert.equal(s.prescriptions.find(p=>p.variantId==='single').minReps,8);
  assert.equal(state.sets.find(x=>x.id==='front-set').variantId,'front');
  assert.equal(state.routine.revision,1);
  assert.equal(s.rules.contrast,undefined);
  assert.equal((await post({action:'swap_variant',sessionId:'heavy',from:'single',to:'front',force:true})).status,200);
  assert.deepEqual((await read()).sessions.find(s=>s.id==='heavy').rules.program.lifts.find(l=>l.variantId==='front'),old);
 }finally{h.close();}
});

test('low-impact adjustment rejects jumping, retains logged sets and resumes the same program week next time',async()=>{
 const h=await accountHarness();
 try{
  const {post,read,log}=await setup(h);
  const initial=(await read()).sessions.find(s=>s.id==='heavy');
  await log('first-front','front',initial.rules.program.lifts[0].weight.both,3);
  const before=await read();
  assert.equal((await post({action:'adapt_strength',sessionId:'heavy',variantIds:['jump']})).status,400);
  assert.equal((await post({action:'adapt_strength',sessionId:'heavy',variantIds:['single','rdl']})).status,200);
  let state=await read();
  assert.deepEqual(state.sets,before.sets);
  assert.deepEqual(state.routine,before.routine);
  const adjusted=state.sessions.find(s=>s.id==='heavy');
  assert.equal(adjusted.rules.adaptation,'low-impact');
  for(const id of ['jump','front'])assert.ok(adjusted.rules.skipped.includes(id));
  assert.equal(adjusted.rules.contrast,undefined);
  assert.deepEqual(adjusted.rules.program.lifts.map(l=>[l.variantId,l.sets,l.repOutTarget,l.weight]),[['single',2,null,{}],['rdl',2,null,{}]]);
  assert.equal((await post({action:'swap_variant',sessionId:'heavy',from:'single',to:'jump-extra',force:true})).status,400);
  await log('strength-set','rdl',30,8);
  assert.equal((await post({action:'finish',sessionId:'heavy'})).status,200);
  assert.equal((await post({action:'start',id:'next',name:'Heavy lower',plan:['front','jump','rdl'],workoutId:'lower',expectedRoutineRevision:1})).status,200);
  state=await read();
  const resumed=state.sessions.find(s=>s.id==='next');
  assert.equal(resumed.rules.program.week,initial.rules.program.week);
  assert.deepEqual(resumed.plan,initial.plan);
  assert.equal(resumed.rules.program.lifts.find(l=>l.variantId==='front').weight.both,initial.rules.program.lifts[0].weight.both);
 }finally{h.close();}
});

async function setup(h){
 const cookie=(await h.login(h.loginKey)).headers.get('set-cookie').split(';')[0];
 const post=a=>h.call('/api/workout',cookie,a),read=async()=>(await h.call('/api/workout',cookie)).json();
 const mk=async(id,name,unilateral=false)=>assert.equal((await post({action:'variant',id,exerciseId:'',baseName:name,name,equipment:'Gym',unilateral,loadMode:unilateral?'per leg':'total load',increment:5,minReps:8,maxReps:12,defaultSets:3})).status,200);
 await mk('front','Front squat');await mk('single','Single-leg squat',true);await mk('jump','Box jump');
 await mk('jump-extra','Pogo hops');await mk('rdl','RDL');
 const plan=['front','jump','rdl'];
 const routine={name:'Strength',notes:'',constraints:[],workouts:[{id:'lower',name:'Heavy lower',notes:'',timeLimitMinutes:null,contrast:{pair:['front','jump'],restAfterFirst:60,restAfterSecond:90},exercises:plan.map((variantId,i)=>({variantId,sets:i===0?4:3,minReps:i===2?8:3,maxReps:i===2?12:3,targetRir:2}))}],program:{id:'strength',lifts:[
  {workoutId:'lower',variantId:'front',profile:'athletic',trainingMax:225,intensity:.8},
  {workoutId:'lower',variantId:'jump',profile:'plyometric'},
  {workoutId:'lower',variantId:'rdl',profile:'controlled',startingWeight:80},
 ]}};
 assert.equal((await post({action:'save_routine',requestId:'save',expectedRevision:0,reason:'test',routine})).status,200);
 assert.equal((await post({action:'start',id:'heavy',name:'Heavy lower',plan,workoutId:'lower',expectedRoutineRevision:1})).status,200);
 const log=async(id,variantId,weight,reps)=>assert.equal((await post({action:'log',id,sessionId:'heavy',variantId,weight,reps,rir:3,side:'both',type:'working',painLocation:'',painSeverity:0,note:''})).status,200);
 return {post,read,log};
}

test('front squat to leg press uses the selected machine’s working load and rep range',async()=>{
 const h=await accountHarness();
 try{
  const cookie=(await h.login(h.loginKey)).headers.get('set-cookie').split(';')[0];
  const post=a=>h.call('/api/workout',cookie,a),read=async()=>(await h.call('/api/workout',cookie)).json();
  for(const id of ['leg-press-a','leg-press-b'])assert.equal((await post({
   action:'variant',id,exerciseId:'',baseName:'Leg press',name:id==='leg-press-a'?'Leg press, machine A':'Leg press, machine B',
   equipment:'Leg press',unilateral:false,loadMode:'machine load',increment:5,minReps:10,maxReps:15,defaultSets:3,
  })).status,200);
  const historyId='press-history';
  assert.equal((await post({action:'start',id:historyId,name:'Leg press history',plan:['leg-press-a','leg-press-b']})).status,200);
  const makeSet=(id,sessionId,variantId,weight,reps,type='working')=>({
   action:'log',id,sessionId,variantId,weight,reps,rir:2,side:'both',type,painLocation:'',painSeverity:0,note:'',
  });
  for(const set of [
   makeSet('a-working',historyId,'leg-press-a',155,12),
   makeSet('a-115-warmup',historyId,'leg-press-a',115,10,'warmup'),
   makeSet('b-working',historyId,'leg-press-b',225,12),
  ])assert.equal((await post(set)).status,200);
  assert.equal((await post({action:'finish',sessionId:historyId})).status,200);
  await setup(h);
  const sessionId='heavy';
  const swap=await post({action:'swap_variant',sessionId,from:'front',to:'leg-press-a',force:true});
  assert.equal(swap.status,200);
  const active=(await read()).sessions.find(s=>s.id===sessionId);
  const press=active.rules.program.lifts.find(l=>l.variantId==='leg-press-a');
  assert.deepEqual([press.weight.both,press.reps,press.maxReps],[155,10,15]);
  assert.equal((await post(makeSet('a-working-today',sessionId,'leg-press-a',155,11))).status,200);
  const logged=(await read()).sets.find(s=>s.id==='a-working-today');
  assert.deepEqual([logged.suggestedWeight,logged.suggestedReps],[155,10]);
 }finally{h.close();}
});
