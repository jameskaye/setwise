import test from 'node:test';
import assert from 'node:assert/strict';
import {accountHarness} from './account-harness.mjs';

// Swap calibration must match the substitute's rep scheme (Dec 20, 2026):
// single-leg leg press history was 155x5, but swapped into a 3-rep slot it
// was prescribed 155x3 @ 2 RIR — far too light. Calibration now converts
// the demonstrated performance to the prescribed reps at the target RIR
// via Epley effective reps (reps + RIR; unrecorded RIR counts as 2, the
// codebase convention), rounded to the variant increment. Adjustments
// under 2 effective reps are noise and keep the inherited weight verbatim.

async function setup(h) {
  const cookie = (await h.login(h.loginKey)).headers.get('set-cookie').split(';')[0];
  const read = async () => (await h.call('/api/workout', cookie)).json();
  const post = (a) => h.call('/api/workout', cookie, a);
  const mk = async (id, name, {minReps = 8, maxReps = 12, increment = 5, loadMode = 'total load', unilateral = false} = {}) =>
    assert.equal((await post({action:'variant', id, exerciseId:'', baseName:name, name, equipment:'Gym', unilateral, loadMode, increment, minReps, maxReps, defaultSets:3})).status, 200);
  const insertSet = (sid, vid, weight, reps, {rir = null, type = 'working', side = 'both', at = 1} = {}) =>
    h.sql.prepare(`INSERT INTO sets (id,owner,session_id,variant_id,created_at,weight,reps,rir,side,type,pain_location,pain_severity,note,suggested_weight,suggested_reps) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(crypto.randomUUID(), 'original-owner', sid, vid, at, weight, reps, rir, side, type, '', 0, '', null, null);
  const history = async (vid, sets) => {
    const sid = crypto.randomUUID();
    assert.equal((await post({action:'start', id:sid, name:'History', plan:[vid]})).status, 200);
    sets.forEach((s, i) => insertSet(sid, vid, s.weight, s.reps, {...s, at: i + 1}));
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);
  };
  const activeLift = async (vid) => (await read()).sessions.find(s => s.status === 'active').rules.program.lifts.find(l => l.variantId === vid);
  // Routine with a heavy 4x3 @ 2 RIR front-squat slot plus an RDL accessory
  // that must stay frozen across swaps of the squat slot.
  const saveRoutine = async (exercises, lifts) => {
    const routine = {name:'SwapCal', notes:'', constraints:[], program:{id:'swapcal-cycle', lifts},
      workouts:[{id:'swapcal-w', name:'SwapCal day', notes:'', timeLimitMinutes:null, exercises}]};
    assert.equal((await post({action:'save_routine', requestId:crypto.randomUUID(), expectedRevision:0, reason:'test', routine})).status, 200);
  };
  const startDay = async (plan) => {
    const sid = crypto.randomUUID();
    assert.equal((await post({action:'start', id:sid, name:'Swap day', plan, workoutId:'swapcal-w', expectedRoutineRevision:1})).status, 200);
    return sid;
  };
  return {post, read, mk, insertSet, history, activeLift, saveRoutine, startDay};
}

const squatSlot = {
  exercises: [
    {variantId:'sc-front', sets:4, minReps:3, maxReps:3, targetRir:2},
    {variantId:'sc-rdl', sets:3, minReps:5, maxReps:5, targetRir:2},
  ],
  lifts: [
    {workoutId:'swapcal-w', variantId:'sc-front', profile:'athletic', trainingMax:255, intensity:0.8},
    {workoutId:'swapcal-w', variantId:'sc-rdl', profile:'accessory', startingWeight:205},
  ],
};

// Dec 20 case: history 155x5 (RIR unrecorded -> 2), substitute prescribed
// 3 reps @ 2 RIR. Effective reps 7 -> 5, so 155 * 37/35 = 163.9 -> 165.
test('swap calibration: 155x5 history prescribed 3 reps @ 2 RIR increases to 165', async () => {
  const h = await accountHarness();
  try {
    const {post, mk, history, activeLift, saveRoutine, startDay} = await setup(h);
    await mk('sc-front', 'Front squat');
    await mk('sc-rdl', 'RDL');
    await mk('sc-press', 'Single-leg leg press', {minReps:3, maxReps:5, loadMode:'machine load', unilateral:true});
    await history('sc-press', [{weight:155, reps:5}, {weight:155, reps:5}, {weight:155, reps:5}]);
    await saveRoutine(squatSlot.exercises, squatSlot.lifts);
    const sid = await startDay(['sc-front', 'sc-rdl']);
    assert.equal((await post({action:'swap_variant', sessionId:sid, from:'sc-front', to:'sc-press', force:true})).status, 200);
    const press = await activeLift('sc-press');
    assert.equal(press.reps, 3, 'substitute prescribed 3 reps');
    assert.equal(press.weight.both, 165, '155x5 history converts up for a 3-rep prescription, not copied verbatim');
    assert.equal(press.weight.left, 165);
    assert.equal(press.weight.right, 165);
    assert.equal((await activeLift('sc-rdl')).weight.both, 205, 'unchanged lift keeps its frozen load');
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);
  } finally { h.close(); }
});

// Same demonstrated reps as prescribed: weight copied exactly as before.
// A 1-effective-rep difference is below the materiality threshold and also
// keeps the inherited weight.
test('swap calibration: matching reps (and 1-rep difference) keep the weight verbatim', async () => {
  const h = await accountHarness();
  try {
    const {post, mk, history, activeLift, saveRoutine, startDay} = await setup(h);
    await mk('sc-front', 'Front squat');
    await mk('sc-rdl', 'RDL');
    await mk('sc-press', 'Leg press', {minReps:3, maxReps:5, loadMode:'machine load'});
    await mk('sc-press2', 'Leg press 2', {minReps:3, maxReps:5, loadMode:'machine load'});
    await history('sc-press', [{weight:155, reps:3}, {weight:155, reps:3}]);
    await history('sc-press2', [{weight:155, reps:4}, {weight:155, reps:4}]);
    await saveRoutine(squatSlot.exercises, squatSlot.lifts);
    let sid = await startDay(['sc-front', 'sc-rdl']);
    assert.equal((await post({action:'swap_variant', sessionId:sid, from:'sc-front', to:'sc-press', force:true})).status, 200);
    assert.equal((await activeLift('sc-press')).weight.both, 155, 'history at the prescribed reps: unchanged');
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);
    sid = await startDay(['sc-front', 'sc-rdl']);
    assert.equal((await post({action:'swap_variant', sessionId:sid, from:'sc-front', to:'sc-press2', force:true})).status, 200);
    assert.equal((await activeLift('sc-press2')).weight.both, 155, '1 effective rep difference: below threshold, unchanged');
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);
  } finally { h.close(); }
});

// Reverse direction: heavy low-rep history prescribed for higher reps must
// come down. 200x3 (RIR unrecorded -> 2) for 8 reps @ 2 RIR:
// effective reps 5 -> 10, so 200 * 35/40 = 175.
test('swap calibration: 200x3 history prescribed 8 reps @ 2 RIR decreases to 175', async () => {
  const h = await accountHarness();
  try {
    const {post, mk, history, activeLift, saveRoutine, startDay} = await setup(h);
    await mk('sc-front', 'Front squat');
    await mk('sc-rdl', 'RDL');
    await mk('sc-press', 'Leg press', {minReps:8, maxReps:10, loadMode:'machine load'});
    await history('sc-press', [{weight:200, reps:3}, {weight:200, reps:3}]);
    await saveRoutine(squatSlot.exercises, squatSlot.lifts);
    const sid = await startDay(['sc-front', 'sc-rdl']);
    assert.equal((await post({action:'swap_variant', sessionId:sid, from:'sc-front', to:'sc-press', force:true})).status, 200);
    const press = await activeLift('sc-press');
    assert.equal(press.reps, 8, 'substitute prescribed 8 reps');
    assert.equal(press.weight.both, 175, '200x3 history converts down for an 8-rep prescription');
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);
  } finally { h.close(); }
});

// Existing safeguards: warmup-only history, another variant's history, and
// a genuinely new lift never calibrate — the substitute stays blank
// ("choose a starting load") rather than inheriting any number.
test('swap calibration: warmup-only, other-variant, and new-lift history stay blank', async () => {
  const h = await accountHarness();
  try {
    const {post, mk, history, activeLift, saveRoutine, startDay} = await setup(h);
    await mk('sc-front', 'Front squat');
    await mk('sc-rdl', 'RDL');
    await mk('sc-warmup-only', 'Warmup only press', {minReps:3, maxReps:5, loadMode:'machine load'});
    await mk('sc-other', 'Other machine', {minReps:3, maxReps:5, loadMode:'machine load'});
    await mk('sc-no-history', 'No history press', {minReps:3, maxReps:5, loadMode:'machine load'});
    await mk('sc-brand-new', 'Brand new press', {minReps:3, maxReps:5, loadMode:'machine load'});
    await history('sc-warmup-only', [{weight:155, reps:5, type:'warmup'}, {weight:115, reps:5, type:'warmup'}]);
    await history('sc-other', [{weight:225, reps:5}]);
    await saveRoutine(squatSlot.exercises, squatSlot.lifts);
    for (const to of ['sc-warmup-only', 'sc-no-history', 'sc-brand-new']) {
      const sid = await startDay(['sc-front', 'sc-rdl']);
      assert.equal((await post({action:'swap_variant', sessionId:sid, from:'sc-front', to, force:true})).status, 200);
      assert.deepEqual((await activeLift(to)).weight, {}, `${to}: no defensible history, stays blank`);
      assert.equal((await activeLift('sc-rdl')).weight.both, 205, 'unchanged lift keeps its frozen load');
      assert.equal((await post({action:'finish', sessionId:sid})).status, 200);
    }
  } finally { h.close(); }
});

// Recorded RIR counts: 100x8 taken to failure (RIR 0) prescribed 8 reps
// @ 2 RIR must come down even though the rep count matches.
// Effective reps 8 -> 10, so 100 * 38/40 = 95.
test('swap calibration: recorded RIR adjusts even at matching reps', async () => {
  const h = await accountHarness();
  try {
    const {post, mk, history, activeLift, saveRoutine, startDay} = await setup(h);
    await mk('sc-front', 'Front squat');
    await mk('sc-rdl', 'RDL');
    await mk('sc-press', 'Leg press', {minReps:8, maxReps:10, loadMode:'machine load'});
    await history('sc-press', [{weight:100, reps:8, rir:0}]);
    await saveRoutine(squatSlot.exercises, squatSlot.lifts);
    const sid = await startDay(['sc-front', 'sc-rdl']);
    assert.equal((await post({action:'swap_variant', sessionId:sid, from:'sc-front', to:'sc-press', force:true})).status, 200);
    assert.equal((await activeLift('sc-press')).weight.both, 95, 'failure set converts down for a 2 RIR prescription');
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);
  } finally { h.close(); }
});

// Linked accessory swaps share the calibration: slot prescribes 8 reps
// @ 1 RIR, linked variant history is 210x6 @ 1 RIR.
// Effective reps 7 -> 9, so 210 * 37/39 = 199.2 -> 200, not verbatim 210.
test('swap calibration: linked accessory swap converts for the slot rep scheme', async () => {
  const h = await accountHarness();
  try {
    const {post, mk, history, activeLift, saveRoutine, startDay} = await setup(h);
    await mk('sc-db-bench', 'DB bench', {minReps:8, maxReps:10, loadMode:'per dumbbell'});
    await mk('sc-smith-bench', 'Smith bench', {minReps:8, maxReps:10});
    await history('sc-smith-bench', [{weight:210, reps:6, rir:1}, {weight:210, reps:6, rir:1}]);
    await saveRoutine(
      [{variantId:'sc-db-bench', linkedVariants:['sc-smith-bench'], sets:3, minReps:8, maxReps:10, targetRir:1}],
      [
        {workoutId:'swapcal-w', variantId:'sc-db-bench', profile:'accessory', startingWeight:90},
        {workoutId:'swapcal-w', variantId:'sc-smith-bench', profile:'auxiliary', trainingMaxOverride:230},
      ]);
    const sid = await startDay(['sc-db-bench']);
    assert.equal((await post({action:'swap_variant', sessionId:sid, from:'sc-db-bench', to:'sc-smith-bench'})).status, 200);
    assert.equal((await activeLift('sc-smith-bench')).weight.both, 200, '210x6 history converts down for the 8-rep slot');
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);
  } finally { h.close(); }
});
