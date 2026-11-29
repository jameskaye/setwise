import test from 'node:test';
import assert from 'node:assert/strict';
import {accountHarness} from './account-harness.mjs';

// End-to-end: forced swap to a unilateral variant whose history was logged
// as side 'both' must calibrate left/right from that history, not inherit
// the replaced exercise's load.
test('e2e: swap calibrates across sides', async () => {
  const h = await accountHarness();
  try {
    const cookie = (await h.login(h.loginKey)).headers.get('set-cookie').split(';')[0];
    const read = async () => (await h.call('/api/workout', cookie)).json();
    const post = (a) => h.call('/api/workout', cookie, a);

    // Create a unilateral calf variant and a bilateral smith variant.
    const mk = (id, name, unilateral) => post({action:'variant', id, exerciseId:'', baseName:name, name, equipment:'Dumbbell', unilateral, loadMode:'per dumbbell', increment:5, minReps:8, maxReps:12, defaultSets:3});
    assert.equal((await mk('e2e-calf', 'E2E Seated Calf', true)).status, 200);
    assert.equal((await mk('e2e-smith', 'E2E Smith', false)).status, 200);

    // History session: log the calf as side 'both' at 245 (insert directly,
    // mirroring production history from an older session).
    let sid = crypto.randomUUID();
    assert.equal((await post({action:'start', id:sid, name:'History', plan:['e2e-calf']})).status, 200);
    h.sql.prepare(`INSERT INTO sets (id,owner,session_id,variant_id,created_at,weight,reps,rir,side,type,pain_location,pain_severity,note,suggested_weight,suggested_reps) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(crypto.randomUUID(), 'original-owner', sid, 'e2e-calf', 1, 245, 15, 1, 'both', 'working', '', 0, '', null, null);
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);

    // New session with the smith (40 lb), then force-swap to the calf.
    const routine = {name:'E2E', notes:'', constraints:[], program:{id:'e2e-cycle', lifts:[{workoutId:'e2e-w', variantId:'e2e-smith', profile:'accessory', startingWeight:40}]}, workouts:[{id:'e2e-w', name:'E2E day', notes:'', timeLimitMinutes:null, exercises:[{variantId:'e2e-smith', sets:3, minReps:8, maxReps:12, targetRir:0}]}]};
    assert.equal((await post({action:'save_routine', requestId:crypto.randomUUID(), expectedRevision:0, reason:'e2e', routine})).status, 200);
    sid = crypto.randomUUID();
    assert.equal((await post({action:'start', id:sid, name:'Swap day', plan:['e2e-smith'], workoutId:'e2e-w', expectedRoutineRevision:1})).status, 200);
    let ctx = await read();
    console.log('CTX keys:', Object.keys(ctx), 'active:', ctx.sessions.find(s=>s.status==='active')?.id ?? null);
    assert.equal(ctx.sessions.find(s=>s.status==='active').rules.program.lifts[0].weight.both, 40, 'smith starts at 40');
    assert.equal((await post({action:'swap_variant', sessionId:sid, from:'e2e-smith', to:'e2e-calf', force:true})).status, 200);
    ctx = await read();
    const lift = ctx.sessions.find(s=>s.status==='active').rules.program.lifts.find(l => l.variantId === 'e2e-calf');
    assert.equal(lift.weight.left, 245, 'left calibrated from both-side history');
    assert.equal(lift.weight.right, 245, 'right calibrated from both-side history');
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);
  } finally { h.close(); }
});
