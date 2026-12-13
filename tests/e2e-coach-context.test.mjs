import test from 'node:test';
import assert from 'node:assert/strict';
import {accountHarness} from './account-harness.mjs';

test('coach profiles are private, versioned, opt-in, and sent with relevant bounded history',async()=>{
 const h=await accountHarness(),originalFetch=globalThis.fetch;
 try{
  const cookieFor=async key=>(await h.login(key)).headers.get('set-cookie').split(';')[0];
  const owner=await cookieFor(h.loginKey);
  const post=(a,c=owner,headers={})=>h.call('/api/coach',c,a,headers);
  const get=async c=>(await h.call('/api/coach',c)).json();
  const workout=a=>h.call('/api/workout',owner,a);
  const profile={goals:'Synthetic soccer goal',schedule:'Synthetic four-day week',limitations:'Synthetic constraint',preferences:'Synthetic training preference'};
  const save={action:'save_profile',expectedRevision:0,profile};
  let calls=0,context;
  globalThis.__accountEnv.OPENROUTER_API_KEY='test-only';
  globalThis.fetch=async(url,o)=>{
   calls++;context=JSON.parse(JSON.parse(o.body).messages.at(-1).content).databaseContext;
   return Response.json({choices:[{message:{content:JSON.stringify({reply:'Synthetic preview',operation:null})}}]});
  };
  assert.equal((await post(save,'')).status,401);
  assert.equal((await post(save,owner,{Origin:'https://other.test'})).status,403);
  assert.equal((await post(save)).status,200);
  assert.equal((await post(save)).status,409);
  assert.equal(calls,0,'saving a profile does not call OpenRouter');
  assert.deepEqual((await get(owner)).coachingProfile,{revision:1,profile});
  const partner=await cookieFor((await (await h.call('/api/account',owner,{action:'create_partner',name:'Partner'})).json()).key);
  assert.deepEqual((await get(partner)).coachingProfile,{revision:0,profile:{goals:'',schedule:'',limitations:'',preferences:''}});

  let s=await (await h.call('/api/workout',owner)).json();
  const [v,other]=s.variants;
  const log=async(id,sessionId,variantId,weight,side,note)=>assert.equal((await workout({
   action:'log',id,sessionId,variantId,weight,reps:9,rir:2,side,type:'working',painLocation:'',painSeverity:0,note,
  })).status,200);
  assert.equal((await workout({action:'start',id:'past-session',name:'Past',plan:[v.id]})).status,200);
  await log('older-extension','past-session',v.id,77,'left','Private historical prose');
  await workout({action:'finish',sessionId:'past-session'});
  assert.equal((await workout({action:'start',id:'today-session',name:'Today',plan:[v.id,other.id]})).status,200);
  assert.equal((await workout({action:'session',sessionId:'today-session',name:'Today',notes:'Private session prose',plan:[v.id,other.id]})).status,200);
  await log('new-extension','today-session',v.id,82,'right','Private recent prose');
  // Simulate additional working sets without their unrelated exercise notes.
  const insert=h.sql.prepare("INSERT INTO sets (id,owner,session_id,variant_id,created_at,weight,reps,rir,side,type,pain_location,pain_severity,note,suggested_weight,suggested_reps) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  for(let i=0;i<22;i++)insert.run('other-'+i,'original-owner','today-session',other.id,Date.now()+i,25,8,2,'both','working','',0,'',null,null);
  const req={action:'propose',requestId:crypto.randomUUID(),message:'Plan a synthetic adjustment'};
  assert.equal((await post(req)).status,200);
  assert.equal(calls,1);
  assert.deepEqual(context.coachingProfile,profile);
  const hist=context.trainingHistory.exercises.find(x=>x.variantId===v.id);
  assert.equal(hist.loadConvention,v.loadMode);
  assert.deepEqual(hist.recentWorkouts.flatMap(x=>x.lastBySide.map(y=>[y.side,y.weight])),[['right',82],['left',77]]);
  assert.ok(context.recentSets.every(x=>x.variantId===other.id),'rolling 20 misses the priority lift; its summarized history survives');
  assert.equal(JSON.stringify(context).includes('Private'),false);
  assert.equal((await post({...req,requestId:crypto.randomUUID()},partner)).status,200);
  assert.equal(context.coachingProfile.goals,'');
  assert.deepEqual(context.trainingHistory.exercises,[]);
 }finally{globalThis.fetch=originalFetch;h.close();}
});
