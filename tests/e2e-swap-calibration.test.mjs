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
    // History was 245x15 @ 1 RIR; the substitute is prescribed 8 reps
    // @ 0 RIR, so calibration converts the load to the rep scheme
    // (245 * 46/38 = 296.6 -> 295) instead of copying 245 verbatim.
    // The point of this test is that both sides calibrate from the
    // both-side history, not the replaced smith's 40.
    assert.equal(lift.weight.left, 295, 'left calibrated from both-side history');
    assert.equal(lift.weight.right, 295, 'right calibrated from both-side history');
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);
  } finally { h.close(); }
});

// End-to-end: a linked accessory swap must calibrate from the new variant's
// own history, not inherit the replaced variant's raw load (Dec 6, 2026:
// DB bench at 75 swapped to Smith bench kept 75; Smith at 210 swapped to
// DB bench kept 210). Also covers the session-build side: DB bench
// prescribes from its own history even when the most recent linked session
// was a Smith bench session at 210.
test('e2e: linked accessory swap calibrates from the new variant\'s own history', async () => {
  const h = await accountHarness();
  try {
    const cookie = (await h.login(h.loginKey)).headers.get('set-cookie').split(';')[0];
    const read = async () => (await h.call('/api/workout', cookie)).json();
    const post = (a) => h.call('/api/workout', cookie, a);
    const insertSet = (sid, vid, weight, reps) => h.sql.prepare(`INSERT INTO sets (id,owner,session_id,variant_id,created_at,weight,reps,rir,side,type,pain_location,pain_severity,note,suggested_weight,suggested_reps) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(crypto.randomUUID(), 'original-owner', sid, vid, 1, weight, reps, 1, 'both', 'working', '', 0, '', null, null);
    const activeLift = async (vid) => (await read()).sessions.find(s=>s.status==='active').rules.program.lifts.find(l => l.variantId === vid);

    const mk = (id, name) => post({action:'variant', id, exerciseId:'', baseName:name, name, equipment:'Dumbbell', unilateral:false, loadMode:'per dumbbell', increment:5, minReps:8, maxReps:10, defaultSets:3});
    assert.equal((await mk('e2e-db-bench', 'E2E DB Bench')).status, 200);
    assert.equal((await mk('e2e-smith-bench', 'E2E Smith Bench')).status, 200);

    // Routine: DB bench accessory (startingWeight 90) linked to Smith bench
    // (auxiliary, TM override 230) — the production Upper B shape.
    const routine = {name:'E2E', notes:'', constraints:[], program:{id:'e2e-cycle', lifts:[
      {workoutId:'e2e-w', variantId:'e2e-db-bench', profile:'accessory', startingWeight:90},
      {workoutId:'e2e-w', variantId:'e2e-smith-bench', profile:'auxiliary', trainingMaxOverride:230},
    ]}, workouts:[{id:'e2e-w', name:'E2E day', notes:'', timeLimitMinutes:null, exercises:[{variantId:'e2e-db-bench', linkedVariants:['e2e-smith-bench'], sets:3, minReps:8, maxReps:10, targetRir:1}]}]};
    assert.equal((await post({action:'save_routine', requestId:crypto.randomUUID(), expectedRevision:0, reason:'e2e', routine})).status, 200);

    // History session 1: DB bench 70x11, 70x10, 70x10 — clears the rep-out target.
    let sid = crypto.randomUUID();
    assert.equal((await post({action:'start', id:sid, name:'DB history', plan:['e2e-db-bench'], workoutId:'e2e-w', expectedRoutineRevision:1})).status, 200);
    for(const reps of [11,10,10])insertSet(sid, 'e2e-db-bench', 70, reps);
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);

    // History session 2: Smith bench 210x6 x3 — the most recent linked session.
    sid = crypto.randomUUID();
    assert.equal((await post({action:'start', id:sid, name:'Smith history', plan:['e2e-db-bench'], workoutId:'e2e-w', expectedRoutineRevision:1, variantChoices:{'e2e-db-bench':'e2e-smith-bench'}})).status, 200);
    for(let i=0;i<3;i++)insertSet(sid, 'e2e-smith-bench', 210, 6);
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);

    // Session 3: DB bench prescribes 75 from its own history, not the Smith 210.
    sid = crypto.randomUUID();
    assert.equal((await post({action:'start', id:sid, name:'Swap day', plan:['e2e-db-bench'], workoutId:'e2e-w', expectedRoutineRevision:1})).status, 200);
    assert.equal((await activeLift('e2e-db-bench')).weight.both, 75, 'DB bench prescribes from its own 70 lb history');
    // Linked swap to Smith bench (no force, no logged sets): calibrates
    // from its own 210x6 @ 1 RIR history, converted to the slot's 8 reps
    // @ 1 RIR (210 * 37/39 = 199.2 -> 200), not the DB 75 and not a
    // verbatim 210 that would fail around rep 6.
    assert.equal((await post({action:'swap_variant', sessionId:sid, from:'e2e-db-bench', to:'e2e-smith-bench'})).status, 200);
    assert.equal((await activeLift('e2e-smith-bench')).weight.both, 200, 'Smith bench calibrates from its own history, not the DB 75');
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);

    // Session 4: start on Smith (210 from its own history), swap back to DB.
    sid = crypto.randomUUID();
    assert.equal((await post({action:'start', id:sid, name:'Reverse swap day', plan:['e2e-db-bench'], workoutId:'e2e-w', expectedRoutineRevision:1, variantChoices:{'e2e-db-bench':'e2e-smith-bench'}})).status, 200);
    assert.equal((await activeLift('e2e-smith-bench')).weight.both, 210, 'Smith bench prescribes from its own history');
    assert.equal((await post({action:'swap_variant', sessionId:sid, from:'e2e-smith-bench', to:'e2e-db-bench'})).status, 200);
    // DB history was 70x11/10/10 @ 1 RIR; converted to the slot's 8 reps
    // @ 1 RIR that is 75 — the same load session-build prescribes from
    // the cleared rep-out — not the Smith 210 and not a verbatim 70.
    assert.equal((await activeLift('e2e-db-bench')).weight.both, 75, 'DB bench calibrates from its own history, not the Smith 210');
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);
  } finally { h.close(); }
});
