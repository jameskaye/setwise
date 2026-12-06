import test from 'node:test';
import assert from 'node:assert/strict';
import {accountHarness} from './account-harness.mjs';

// Regression tests for the Team A fixes checkpointed 2026-12-06
// (commit 27688a3): M1 swap-back progression stash, M3 make_default
// write-time resolution, M5 metric-attempt cleanup on set removal.
// Every test drives the real route through the account harness against a
// fresh DB, so a failure means the live code path is broken, not a mock.
async function setup() {
  const h = await accountHarness();
  const cookie = (await h.login(h.loginKey)).headers.get('set-cookie').split(';')[0];
  const read = async () => (await h.call('/api/workout', cookie)).json();
  const post = async (a) => {
    const r = await h.call('/api/workout', cookie, a);
    return {status: r.status, data: await r.json()};
  };
  const mk = (id, name, unilateral, loadMode, increment = 5) =>
    post({action: 'variant', id, exerciseId: '', baseName: name, name, equipment: 'Dumbbell', unilateral, loadMode, increment, minReps: 8, maxReps: 12, defaultSets: 3});
  const active = async () => (await read()).sessions.find((s) => s.status === 'active');
  const routineOf = async () => (await read()).routine.routine;
  const insertSet = (sid, vid, weight, reps, side = 'both') =>
    h.sql.prepare(`INSERT INTO sets (id,owner,session_id,variant_id,created_at,weight,reps,rir,side,type,pain_location,pain_severity,note,suggested_weight,suggested_reps) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(crypto.randomUUID(), 'original-owner', sid, vid, 1, weight, reps, 1, side, 'working', '', 0, '', null, null);
  const metricAttemptsFor = (setId) =>
    h.sql.prepare(`SELECT id, metric_id, value FROM metric_attempts WHERE set_id = ?`).all(setId);
  return {h, read, post, mk, active, routineOf, insertSet, metricAttemptsFor};
}

// M1 — swap-back progression stash: a bump earned on A must survive a
// round trip A -> B -> A. Pre-checkpoint the swap back re-derived the
// load/TM from finished-session history, which drops the earned bump (an
// accessory at 85 after an 80 -> 85 bump re-seeded at 80).
test('M1: swap A->B->A restores the earned progression on A', async () => {
  const {h, post, mk, active, insertSet} = await setup();
  try {
    assert.equal((await mk('m1b-db-row', 'DB Row', true, 'per dumbbell')).status, 200);
    assert.equal((await mk('m1b-smith-row', 'Smith Row', false, 'total load')).status, 200);
    const routine = {name: 'M1b', notes: '', constraints: [], program: {id: 'm1b-cycle', lifts: [
      {workoutId: 'm1b-w', variantId: 'm1b-db-row', profile: 'accessory', startingWeight: 80},
      {workoutId: 'm1b-w', variantId: 'm1b-smith-row', profile: 'auxiliary', trainingMaxOverride: 180},
    ]}, workouts: [{id: 'm1b-w', name: 'M1b day', notes: '', timeLimitMinutes: null,
      exercises: [{variantId: 'm1b-db-row', linkedVariants: ['m1b-smith-row'], sets: 3, minReps: 8, maxReps: 10, targetRir: 1}]}]};
    assert.equal((await post({action: 'save_routine', requestId: crypto.randomUUID(), expectedRevision: 0, reason: 'm1b', routine})).status, 200);

    // History: DB row 80x10 x3, hitting the 10-rep rep-out target.
    let sid = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sid, name: 'DB row history', plan: ['m1b-db-row'], workoutId: 'm1b-w', expectedRoutineRevision: 1})).status, 200);
    for (let i = 0; i < 3; i++) insertSet(sid, 'm1b-db-row', 80, 10);
    assert.equal((await post({action: 'finish', sessionId: sid})).status, 200);

    // New session prescribes the bumped 85.
    sid = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sid, name: 'Swap-back day', plan: ['m1b-db-row'], workoutId: 'm1b-w', expectedRoutineRevision: 1})).status, 200);
    let lift = (await active()).rules.program.lifts.find((l) => l.variantId === 'm1b-db-row');
    assert.equal(lift.weight.left, 85, 'DB row earned the 80 -> 85 bump');
    assert.equal(lift.weight.right, 85);

    // Swap out to the Smith row: the bumped prescription is stashed.
    assert.equal((await post({action: 'swap_variant', sessionId: sid, from: 'm1b-db-row', to: 'm1b-smith-row'})).status, 200);
    let s = await active();
    assert.equal(s.rules.program.lifts.find((l) => l.variantId === 'm1b-smith-row').weight.both, 110, 'Smith row seeds from its own TM override, not the DB load');
    assert.equal(s.rules.swappedLifts?.['m1b-db-row']?.weight.left, 85, 'swapped-out lift is stashed with its earned progression');
    assert.equal(s.rules.swappedLifts?.['m1b-db-row']?.weight.right, 85);

    // Swap back: the stashed prescription returns verbatim.
    assert.equal((await post({action: 'swap_variant', sessionId: sid, from: 'm1b-smith-row', to: 'm1b-db-row'})).status, 200);
    s = await active();
    lift = s.rules.program.lifts.find((l) => l.variantId === 'm1b-db-row');
    assert.equal(lift.weight.left, 85, 'swap-back restores the bumped 85, not the 80 history load');
    assert.equal(lift.weight.right, 85);
    assert.equal(s.rules.swappedLifts?.['m1b-db-row'], undefined, 'stash is consumed by the swap back');
    assert.equal((await post({action: 'finish', sessionId: sid})).status, 200);
  } finally { h.close(); }
});

// M3 (linked-choice slot) — make_default resolves the slot at write time
// against the live session. A session started on a linked variation swaps
// from the linked id, not the primary, so the old primary-only lookup
// missed the slot entirely and 400d ("Exercise not in this workout").
test('M3: make_default resolves a linked-choice slot at write time', async () => {
  const {h, post, mk, active, routineOf} = await setup();
  try {
    for (const [id, name, uni, lm] of [
      ['m3a-a', 'A Press', false, 'per dumbbell'],
      ['m3a-b', 'B Press', false, 'per dumbbell'],
      ['m3a-c', 'C Press', false, 'per dumbbell'],
      ['m3a-d', 'D Row', false, 'total load'],
    ]) assert.equal((await mk(id, name, uni, lm)).status, 200, `create ${id}`);
    const routine = {name: 'M3a', notes: '', constraints: [], program: {id: 'm3a-cycle', lifts: [
      {workoutId: 'm3a-w', variantId: 'm3a-a', profile: 'accessory', startingWeight: 80},
      {workoutId: 'm3a-w', variantId: 'm3a-d', profile: 'accessory', startingWeight: 50},
    ]}, workouts: [{id: 'm3a-w', name: 'M3a day', notes: '', timeLimitMinutes: null,
      exercises: [
        {variantId: 'm3a-a', linkedVariants: ['m3a-b', 'm3a-c'], sets: 3, minReps: 8, maxReps: 10, targetRir: 1},
        {variantId: 'm3a-d', sets: 3, minReps: 8, maxReps: 10, targetRir: 1},
      ],
      supersets: [['m3a-a', 'm3a-d']]}]};
    assert.equal((await post({action: 'save_routine', requestId: crypto.randomUUID(), expectedRevision: 0, reason: 'm3a', routine})).status, 200);

    // Start on the linked choice B, then swap B -> C in the session.
    const sid = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sid, name: 'M3a day', plan: ['m3a-a', 'm3a-d'], workoutId: 'm3a-w', expectedRoutineRevision: 1, variantChoices: {'m3a-a': 'm3a-b'}})).status, 200);
    assert.equal((await active()).plan[0], 'm3a-b', 'session performs the linked choice');
    assert.equal((await post({action: 'swap_variant', sessionId: sid, from: 'm3a-b', to: 'm3a-c'})).status, 200);
    assert.equal((await active()).plan[0], 'm3a-c', 'session performs C after the swap');

    // Make C the default, naming the slot by the linked id the client saw.
    const r = await post({action: 'make_default', workoutId: 'm3a-w', oldVariantId: 'm3a-b', newVariantId: 'm3a-c'});
    assert.equal(r.status, 200, `make_default for a linked-choice slot: ${JSON.stringify(r.data).slice(0, 200)}`);
    const w = (await routineOf()).workouts.find((x) => x.id === 'm3a-w');
    assert.equal(w.exercises[0].variantId, 'm3a-c', 'slot now defaults to C');
    assert.equal(w.exercises[0].linkedVariants, undefined, 'linked list is dropped once the slot is renamed');
    assert.deepEqual(w.supersets, [['m3a-c', 'm3a-d']], 'superset remapped through the slot template id');
    const lifts = (await routineOf()).program.lifts.filter((l) => l.workoutId === 'm3a-w');
    const cfg = lifts.find((l) => l.variantId === 'm3a-c');
    assert.equal(cfg.profile, 'accessory');
    assert.equal(cfg.startingWeight, 80, 'seed carries from the slot config');
    assert.equal(lifts.some((l) => l.variantId === 'm3a-a' || l.variantId === 'm3a-b'), false, 'no orphaned config for the old slot ids');
    assert.equal((await post({action: 'finish', sessionId: sid})).status, 200);
  } finally { h.close(); }
});

// M3 (stale id) — after a second swap the client's old id no longer names
// the exercise performing the slot. make_default must refuse instead of
// silently overwriting the wrong default: the old code renamed the slot to
// a variant that was no longer in the session at all.
test('M3: make_default refuses a stale id after the slot moved on', async () => {
  const {h, post, mk, active, routineOf} = await setup();
  try {
    for (const [id, name, uni, lm] of [
      ['m3b-a', 'A Press', false, 'per dumbbell'],
      ['m3b-b', 'B Press', false, 'per dumbbell'],
      ['m3b-c', 'C Press', false, 'per dumbbell'],
      ['m3b-d', 'D Row', false, 'total load'],
    ]) assert.equal((await mk(id, name, uni, lm)).status, 200, `create ${id}`);
    const routine = {name: 'M3b', notes: '', constraints: [], program: {id: 'm3b-cycle', lifts: [
      {workoutId: 'm3b-w', variantId: 'm3b-a', profile: 'accessory', startingWeight: 80},
      {workoutId: 'm3b-w', variantId: 'm3b-d', profile: 'accessory', startingWeight: 50},
    ]}, workouts: [{id: 'm3b-w', name: 'M3b day', notes: '', timeLimitMinutes: null,
      exercises: [
        {variantId: 'm3b-a', linkedVariants: ['m3b-b', 'm3b-c'], sets: 3, minReps: 8, maxReps: 10, targetRir: 1},
        {variantId: 'm3b-d', sets: 3, minReps: 8, maxReps: 10, targetRir: 1},
      ],
      supersets: [['m3b-a', 'm3b-d']]}]};
    assert.equal((await post({action: 'save_routine', requestId: crypto.randomUUID(), expectedRevision: 0, reason: 'm3b', routine})).status, 200);

    const sid = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sid, name: 'M3b day', plan: ['m3b-a', 'm3b-d'], workoutId: 'm3b-w', expectedRoutineRevision: 1})).status, 200);
    assert.equal((await post({action: 'swap_variant', sessionId: sid, from: 'm3b-a', to: 'm3b-b'})).status, 200);
    assert.equal((await post({action: 'swap_variant', sessionId: sid, from: 'm3b-b', to: 'm3b-c'})).status, 200);
    assert.equal((await active()).plan[0], 'm3b-c', 'slot now performs C');

    // Stale call: B no longer performs the slot, so saving B as the
    // default would target the wrong exercise.
    const stale = await post({action: 'make_default', workoutId: 'm3b-w', oldVariantId: 'm3b-a', newVariantId: 'm3b-b'});
    assert.equal(stale.status, 400, `stale make_default is refused: ${JSON.stringify(stale.data).slice(0, 200)}`);
    let w = (await routineOf()).workouts.find((x) => x.id === 'm3b-w');
    assert.equal(w.exercises[0].variantId, 'm3b-a', 'template untouched by the refused call');
    assert.deepEqual(w.supersets, [['m3b-a', 'm3b-d']]);

    // The correct call — naming the variant the slot actually performs —
    // still works.
    const ok = await post({action: 'make_default', workoutId: 'm3b-w', oldVariantId: 'm3b-a', newVariantId: 'm3b-c'});
    assert.equal(ok.status, 200, `live make_default succeeds: ${JSON.stringify(ok.data).slice(0, 200)}`);
    w = (await routineOf()).workouts.find((x) => x.id === 'm3b-w');
    assert.equal(w.exercises[0].variantId, 'm3b-c');
    assert.deepEqual(w.supersets, [['m3b-c', 'm3b-d']]);
    assert.equal((await post({action: 'finish', sessionId: sid})).status, 200);
  } finally { h.close(); }
});

// M5 (side remap) — update_set changing a set's side moves its measured
// attempt to the metric for the new side. Only the lateral bound is
// side-specific (lateral-bound-left/right); the pre-fix code passed the
// side as a second argument metricForVariant never accepted, so the
// attempt stayed on the old side's metric.
test('M5: update_set side change re-maps the measured attempt to the new side', async () => {
  const {h, post, mk, metricAttemptsFor} = await setup();
  try {
    assert.equal((await mk('program-skater-bound', 'Skater Bound', true, 'total load')).status, 200);
    const sid = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sid, name: 'M5 side day', plan: ['program-skater-bound']})).status, 200);
    const setId = crypto.randomUUID();
    assert.equal((await post({action: 'log', id: setId, sessionId: sid, variantId: 'program-skater-bound', weight: 0, reps: 3, rir: 1, side: 'left', type: 'working', painLocation: '', painSeverity: 0, note: '', measure: 60})).status, 200);
    let attempts = metricAttemptsFor(setId);
    assert.equal(attempts.length, 1, 'one measured attempt recorded');
    assert.equal(attempts[0].metric_id, 'lateral-bound-left', 'left-side bound feeds the left metric');
    const upd = await post({action: 'update_set', setId, patch: {side: 'right'}});
    assert.equal(upd.status, 200, `update_set side: ${JSON.stringify(upd.data).slice(0, 200)}`);
    attempts = metricAttemptsFor(setId);
    assert.equal(attempts.length, 1, 'still exactly one measured attempt');
    assert.equal(attempts[0].metric_id, 'lateral-bound-right', 'attempt follows the side change to the right metric');
    assert.equal(attempts[0].value, 60, 'measured value is preserved across the remap');
    assert.equal((await post({action: 'finish', sessionId: sid})).status, 200);
  } finally { h.close(); }
});

// Pre-checkpoint the attempts were orphaned: the derived Epley 1RM (and
// any measured attempt) kept pointing at a set that no longer exists.
// M5 — deleting or undoing a set also removes its metric attempts.
// Pre-checkpoint the attempts were orphaned: the derived Epley 1RM (and
// any measured attempt) kept pointing at a set that no longer exists.
test('M5: delete_set and undo also remove the set metric attempts', async () => {
  const {h, post, mk, metricAttemptsFor} = await setup();
  try {
    // Exact ids matter: the derived Epley 1RM is recorded only for
    // program-front-squat, the measured attempt only for program-vertical-jump.
    assert.equal((await mk('program-front-squat', 'Front Squat', false, 'total load')).status, 200);
    assert.equal((await mk('program-vertical-jump', 'Vertical Jump', false, 'total load')).status, 200);
    const sid = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sid, name: 'M5 day', plan: ['program-front-squat', 'program-vertical-jump']})).status, 200);

    const fsSet = crypto.randomUUID();
    assert.equal((await post({action: 'log', id: fsSet, sessionId: sid, variantId: 'program-front-squat', weight: 100, reps: 5, rir: 1, side: 'both', type: 'working', painLocation: '', painSeverity: 0, note: ''})).status, 200);
    assert.deepEqual(metricAttemptsFor(fsSet).map((a) => a.id), [fsSet + '-e1rm'], 'working front-squat set records its Epley 1RM attempt');
    assert.equal(metricAttemptsFor(fsSet)[0].metric_id, 'front-squat-e1rm');

    const vjSet = crypto.randomUUID();
    assert.equal((await post({action: 'log', id: vjSet, sessionId: sid, variantId: 'program-vertical-jump', weight: 0, reps: 3, rir: 1, side: 'both', type: 'working', painLocation: '', painSeverity: 0, note: '', measure: 24})).status, 200);
    assert.deepEqual(metricAttemptsFor(vjSet).map((a) => a.id), [vjSet + '-metric'], 'measured jump set records its metric attempt');

    // delete_set removes the derived attempt with the set, and only it.
    const del = await post({action: 'delete_set', setId: fsSet});
    assert.equal(del.status, 200, `delete_set: ${JSON.stringify(del.data).slice(0, 200)}`);
    assert.deepEqual(metricAttemptsFor(fsSet), [], 'derived Epley attempt is gone with its set');
    assert.equal(metricAttemptsFor(vjSet).length, 1, 'the other set keeps its attempt');

    // undo (the jump set is the latest in the session) removes the
    // measured attempt with the set.
    const und = await post({action: 'undo', setId: vjSet, sessionId: sid});
    assert.equal(und.status, 200, `undo: ${JSON.stringify(und.data).slice(0, 200)}`);
    assert.deepEqual(metricAttemptsFor(vjSet), [], 'measured attempt is gone with its undone set');
    assert.equal((await post({action: 'finish', sessionId: sid})).status, 200);
  } finally { h.close(); }
});
