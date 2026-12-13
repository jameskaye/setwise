import test from 'node:test';
import assert from 'node:assert/strict';
import {accountHarness} from './account-harness.mjs';

test('expired timer can be cleared without finishing, losing prior work, or removing other rules',async()=>{
 const h=await accountHarness();
 try{
 const cookie=(await h.login(h.loginKey)).headers.get('set-cookie').split(';')[0];
 const post=a=>h.call('/api/workout',cookie,a),read=async()=>(await h.call('/api/workout',cookie)).json();
 const {id}= (await read()).variants.find(v=>!v.unilateral && v.name==='Dumbbell RDL');
 const sessionId='timer-lower-test';
 assert.equal((await post({action:'start',id:sessionId,name:'Test',plan:[id]})).status,200);
 const log=idSet=>post({action:'log',id:idSet,sessionId,variantId:id,weight:75,reps:8,rir:2,side:'both',type:'working',painLocation:'',painSeverity:0,note:''});
 assert.equal((await log('before-timer')).status,200);
 const active=async()=> (await read()).sessions.find(s=>s.id===sessionId);
 const setRules=rules=>h.sql.prepare('UPDATE sessions SET rules=? WHERE id=? AND owner=?').run(JSON.stringify(rules),sessionId,'original-owner');
 const future=Date.now()+120000;
 setRules({deadline:future,maxSets:3,targetRir:2});
 assert.equal((await post({action:'resume_timer',sessionId})).status,200);
 assert.equal((await active()).rules.deadline,future,'a live timer remains on');
 setRules({deadline:Date.now()-5000,maxSets:3,targetRir:2});
 assert.equal((await log('after-timer')).status,400,'timer still stops ordinary logging until user chooses Continue');
 const resume={action:'resume_timer',sessionId};
 assert.equal((await post(resume)).status,200);
 assert.equal((await post(resume)).status,200,'retry safe');
 const state=await read(),session=state.sessions.find(s=>s.id===sessionId);
 assert.equal(session.status,'active');assert.equal(session.endedAt,null);
 assert.deepEqual(session.rules,{maxSets:3,targetRir:2});assert.equal(state.sets.find(s=>s.id==='before-timer').weight,75);
 assert.equal((await log('after-timer')).status,200);
 assert.equal((await read()).sets.filter(s=>s.sessionId===sessionId).length,2);
 }finally{h.close();}
});
