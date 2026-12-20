import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {accountHarness} from './account-harness.mjs';

// Regression tests for the HIGH/MEDIUM/LOW bugs fixed 2026-12-06
// (audit ~/workspace/setwise-audit-2026-12-06.md + second auditor).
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
  return {h, read, post, mk, active, routineOf, insertSet};
}

// B1 — make_default on a supersetted exercise used to 400 ("Check your
// entries"): the superset still named the old variant, which the schema
// rejects, and the new lift config lost its seed.
test('B1: make_default remaps supersets/contrast and preserves the seed', async () => {
  const {h, post, mk, routineOf} = await setup();
  try {
    for (const [id, name, uni, lm] of [
      ['b1-db-bench', 'DB Bench', false, 'per dumbbell'],
      ['b1-db-incline', 'DB Incline', false, 'per dumbbell'],
      ['b1-db-row', 'DB Row', true, 'per dumbbell'],
      ['b1-smith-row', 'Smith Row', false, 'total load'],
    ]) assert.equal((await mk(id, name, uni, lm)).status, 200, `create ${id}`);
    const routine = {name: 'B1', notes: '', constraints: [], program: {id: 'b1-cycle', lifts: [
      {workoutId: 'b1-w', variantId: 'b1-db-bench', profile: 'accessory', startingWeight: 90},
      {workoutId: 'b1-w', variantId: 'b1-db-row', profile: 'accessory', startingWeight: 85},
    ]}, workouts: [{id: 'b1-w', name: 'B1 day', notes: '', timeLimitMinutes: null,
      exercises: [
        {variantId: 'b1-db-bench', linkedVariants: ['b1-db-incline'], sets: 3, minReps: 8, maxReps: 10, targetRir: 1},
        {variantId: 'b1-db-row', sets: 3, minReps: 8, maxReps: 10, targetRir: 1},
      ],
      supersets: [['b1-db-bench', 'b1-db-row']],
      contrast: {pair: ['b1-db-bench', 'b1-db-row'], restAfterFirst: 60, restAfterSecond: 120}}]};
    assert.equal((await post({action: 'save_routine', requestId: crypto.randomUUID(), expectedRevision: 0, reason: 'b1', routine})).status, 200);

    // Same load mode: DB bench -> DB incline. The pairing, the contrast
    // pair and the 90 lb seed must all follow the replacement.
    const r1 = await post({action: 'make_default', workoutId: 'b1-w', oldVariantId: 'b1-db-bench', newVariantId: 'b1-db-incline'});
    assert.equal(r1.status, 200, `make_default succeeds for a supersetted exercise: ${JSON.stringify(r1.data).slice(0, 200)}`);
    let w = (await routineOf()).workouts.find((x) => x.id === 'b1-w');
    assert.deepEqual(w.supersets, [['b1-db-incline', 'b1-db-row']], 'superset remapped through make_default');
    assert.deepEqual(w.contrast.pair, ['b1-db-incline', 'b1-db-row'], 'contrast remapped through make_default');
    assert.equal(w.exercises[0].variantId, 'b1-db-incline');
    let cfg = (await routineOf()).program.lifts.find((l) => l.variantId === 'b1-db-incline');
    assert.equal(cfg.profile, 'accessory');
    assert.equal(cfg.startingWeight, 90, 'seed carries when load modes match');
    assert.equal((await routineOf()).program.lifts.some((l) => l.variantId === 'b1-db-bench'), false, 'old config removed');

    // Different load mode: DB row (per dumbbell, seed 85) -> Smith row
    // (total load). The pairing still remaps, but the per-dumbbell seed
    // must NOT become a total-load seed.
    const r2 = await post({action: 'make_default', workoutId: 'b1-w', oldVariantId: 'b1-db-row', newVariantId: 'b1-smith-row'});
    assert.equal(r2.status, 200, `make_default succeeds across load modes: ${JSON.stringify(r2.data).slice(0, 200)}`);
    w = (await routineOf()).workouts.find((x) => x.id === 'b1-w');
    assert.deepEqual(w.supersets, [['b1-db-incline', 'b1-smith-row']]);
    assert.deepEqual(w.contrast.pair, ['b1-db-incline', 'b1-smith-row']);
    cfg = (await routineOf()).program.lifts.find((l) => l.variantId === 'b1-smith-row');
    assert.equal(cfg.profile, 'accessory');
    assert.equal(cfg.startingWeight, undefined, 'per-dumbbell seed must not carry to a total-load variant');
  } finally { h.close(); }
});

// B2 — start() copied template.supersets/template.contrast verbatim, so a
// session started on a linked variation kept rules naming a variant that is
// not in the plan and supersetFor/contrast never engaged.
test('B2: start remaps supersets and contrast through variantChoices', async () => {
  const {h, post, mk, active} = await setup();
  try {
    for (const [id, name, uni, lm] of [
      ['b2-db-bench', 'DB Bench', false, 'per dumbbell'],
      ['b2-smith-bench', 'Smith Bench', false, 'total load'],
      ['b2-db-row', 'DB Row', true, 'per dumbbell'],
    ]) assert.equal((await mk(id, name, uni, lm)).status, 200, `create ${id}`);
    const routine = {name: 'B2', notes: '', constraints: [], program: {id: 'b2-cycle', lifts: [
      {workoutId: 'b2-w', variantId: 'b2-db-bench', profile: 'accessory', startingWeight: 90},
      {workoutId: 'b2-w', variantId: 'b2-db-row', profile: 'accessory', startingWeight: 85},
    ]}, workouts: [{id: 'b2-w', name: 'B2 day', notes: '', timeLimitMinutes: null,
      exercises: [
        {variantId: 'b2-db-bench', linkedVariants: ['b2-smith-bench'], sets: 3, minReps: 8, maxReps: 10, targetRir: 1},
        {variantId: 'b2-db-row', sets: 3, minReps: 8, maxReps: 10, targetRir: 1},
      ],
      supersets: [['b2-db-bench', 'b2-db-row']],
      contrast: {pair: ['b2-db-bench', 'b2-db-row'], restAfterFirst: 60, restAfterSecond: 120}}]};
    assert.equal((await post({action: 'save_routine', requestId: crypto.randomUUID(), expectedRevision: 0, reason: 'b2', routine})).status, 200);
    const sid = crypto.randomUUID();
    const r = await post({action: 'start', id: sid, name: 'B2 day', plan: ['b2-db-bench', 'b2-db-row'], workoutId: 'b2-w', expectedRoutineRevision: 1, variantChoices: {'b2-db-bench': 'b2-smith-bench'}});
    assert.equal(r.status, 200, `start with variantChoices: ${JSON.stringify(r.data).slice(0, 200)}`);
    const s = await active();
    assert.equal(s.plan[0], 'b2-smith-bench', 'plan uses the chosen variation');
    assert.deepEqual(s.rules.supersets, [['b2-smith-bench', 'b2-db-row']], 'supersets remapped through the choice');
    assert.deepEqual(s.rules.contrast.pair, ['b2-smith-bench', 'b2-db-row'], 'contrast remapped through the choice');
    assert.equal(s.rules.contrast.restAfterFirst, 60, 'contrast rest carries over');
    assert.equal((await post({action: 'finish', sessionId: sid})).status, 200);
  } finally { h.close(); }
});

// B3 — swap_variant remapped skipped and supersets but not contrast, so the
// contrast timer kept pointing at the swapped-out exercise.
test('B3: swap_variant remaps contrast', async () => {
  const {h, post, mk, active} = await setup();
  try {
    for (const [id, name] of [
      ['b3-front-squat', 'Front Squat'],
      ['b3-alt-squat', 'Alt Squat'],
      ['b3-vertical-jump', 'Vertical Jump'],
    ]) assert.equal((await mk(id, name, false, 'total load')).status, 200, `create ${id}`);
    const routine = {name: 'B3', notes: '', constraints: [], program: {id: 'b3-cycle', lifts: [
      {workoutId: 'b3-w', variantId: 'b3-front-squat', profile: 'athletic', trainingMax: 255, intensity: 0.8},
      {workoutId: 'b3-w', variantId: 'b3-vertical-jump', profile: 'plyometric'},
    ]}, workouts: [{id: 'b3-w', name: 'B3 day', notes: '', timeLimitMinutes: null,
      exercises: [
        {variantId: 'b3-front-squat', linkedVariants: ['b3-alt-squat'], sets: 4, minReps: 3, maxReps: 3, targetRir: 2},
        {variantId: 'b3-vertical-jump', sets: 3, minReps: 3, maxReps: 3, targetRir: 0},
      ],
      supersets: [['b3-front-squat', 'b3-vertical-jump']],
      contrast: {pair: ['b3-front-squat', 'b3-vertical-jump'], restAfterFirst: 60, restAfterSecond: 120}}]};
    assert.equal((await post({action: 'save_routine', requestId: crypto.randomUUID(), expectedRevision: 0, reason: 'b3', routine})).status, 200);
    const sid = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sid, name: 'B3 day', plan: ['b3-front-squat', 'b3-vertical-jump'], workoutId: 'b3-w', expectedRoutineRevision: 1})).status, 200);
    assert.deepEqual((await active()).rules.contrast.pair, ['b3-front-squat', 'b3-vertical-jump']);
    const r = await post({action: 'swap_variant', sessionId: sid, from: 'b3-front-squat', to: 'b3-alt-squat'});
    assert.equal(r.status, 200, `swap: ${JSON.stringify(r.data).slice(0, 200)}`);
    const s = await active();
    assert.deepEqual(s.rules.contrast.pair, ['b3-alt-squat', 'b3-vertical-jump'], 'contrast follows the swap');
    assert.equal(s.rules.contrast.restAfterFirst, 60, 'contrast rest is per pair position');
    assert.deepEqual(s.rules.supersets, [['b3-alt-squat', 'b3-vertical-jump']]);
    assert.equal((await post({action: 'finish', sessionId: sid})).status, 200);
  } finally { h.close(); }
});

// B4 — production case: Smith row has 0 logged sets ever and its config
// carries only trainingMaxOverride 180, no startingWeight. Swapping an
// 80 lb per-dumbbell DB row to it kept 80 as a total Smith load.
test('B4: no-history linked swap seeds from the new variant, never the old raw load', async () => {
  const {h, post, mk, active, insertSet} = await setup();
  try {
    assert.equal((await mk('b4-db-row', 'DB Row', true, 'per dumbbell')).status, 200);
    assert.equal((await mk('b4-smith-row', 'Smith Row', false, 'total load')).status, 200);
    const routine = {name: 'B4', notes: '', constraints: [], program: {id: 'b4-cycle', lifts: [
      {workoutId: 'b4-w', variantId: 'b4-db-row', profile: 'accessory', startingWeight: 85},
      {workoutId: 'b4-w', variantId: 'b4-smith-row', profile: 'auxiliary', trainingMaxOverride: 180},
    ]}, workouts: [{id: 'b4-w', name: 'B4 day', notes: '', timeLimitMinutes: null,
      exercises: [{variantId: 'b4-db-row', linkedVariants: ['b4-smith-row'], sets: 3, minReps: 8, maxReps: 10, targetRir: 1}]}]};
    assert.equal((await post({action: 'save_routine', requestId: crypto.randomUUID(), expectedRevision: 0, reason: 'b4', routine})).status, 200);

    // History: DB row 80x10 x3 — the replaced variant's load is 80.
    let sid = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sid, name: 'DB row history', plan: ['b4-db-row'], workoutId: 'b4-w', expectedRoutineRevision: 1})).status, 200);
    for (let i = 0; i < 3; i++) insertSet(sid, 'b4-db-row', 80, 10);
    assert.equal((await post({action: 'finish', sessionId: sid})).status, 200);

    // New session prescribes the DB row at 80 from its own history; the
    // linked swap to the never-performed Smith row must NOT stay at 80.
    sid = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sid, name: 'Swap day', plan: ['b4-db-row'], workoutId: 'b4-w', expectedRoutineRevision: 1})).status, 200);
    const dbRow = (await active()).rules.program.lifts.find((l) => l.variantId === 'b4-db-row');
    assert.equal(dbRow.weight.left, 85, 'DB row progressed 80 -> 85 after hitting the 10-rep rep-out target');
    assert.equal(dbRow.weight.right, 85, 'DB row progressed 80 -> 85 after hitting the 10-rep rep-out target');
    assert.equal((await post({action: 'swap_variant', sessionId: sid, from: 'b4-db-row', to: 'b4-smith-row'})).status, 200);
    const lift = (await active()).rules.program.lifts.find((l) => l.variantId === 'b4-smith-row');
    assert.notEqual(lift.weight.both, 85, 'Smith row must not keep the 85 lb per-dumbbell load as a total');
    assert.notEqual(lift.weight.both, 80, 'Smith row must not keep the old 80 lb history load as a total');
    assert.equal(lift.weight.both, 110, 'Smith row seeds from its own TM override: 60% of 180 = 108, rounded to the 5 lb increment');
    assert.equal(lift.weight.left, 110);
    assert.equal(lift.weight.right, 110);
    assert.equal((await post({action: 'finish', sessionId: sid})).status, 200);
  } finally { h.close(); }
});

// log/finish — the fragile JSON-string `rules = ?` guard (plus set-count)
// was removed from supersets/swap/patch in d5dd130 but left in log/finish.
// Rewriting the stored rules JSON in a semantically identical but textually
// different form must not 409 a live session. (A program session is used
// here because a plan-only session's rules are `{}` — pretty-printing `{}` is
// identical to compact, so it cannot exercise the string comparison.)
test('log and finish match on id/owner/status only, not the rules JSON string', async () => {
  const {h, post, mk, active} = await setup();
  try {
    assert.equal((await mk('g1-ext', 'Extension', false, 'total load')).status, 200);
    const routine = {name: 'G1', notes: '', constraints: [], program: {id: 'g1-cycle', lifts: [
      {workoutId: 'g1-w', variantId: 'g1-ext', profile: 'accessory', startingWeight: 95},
    ]}, workouts: [{id: 'g1-w', name: 'Guard day', notes: '', timeLimitMinutes: null,
      exercises: [{variantId: 'g1-ext', sets: 3, minReps: 8, maxReps: 12, targetRir: 1}]}]};
    assert.equal((await post({action: 'save_routine', requestId: crypto.randomUUID(), expectedRevision: 0, reason: 'g1', routine})).status, 200);
    const sid = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sid, name: 'Guard day', plan: ['g1-ext'], workoutId: 'g1-w', expectedRoutineRevision: 1})).status, 200);
    const log = (id) => post({action: 'log', id, sessionId: sid, variantId: 'g1-ext', weight: 95, reps: 10, rir: 2, side: 'both', type: 'working', painLocation: '', painSeverity: 0, note: ''});
    assert.equal((await log(crypto.randomUUID())).status, 200, 'first set logs');
    assert.ok((await active()).rules.program, 'session has program rules to re-serialize');
    const row = h.sql.prepare(`SELECT rules FROM sessions WHERE id = ?`).get(sid);
    const pretty = JSON.stringify(JSON.parse(row.rules), null, 2);
    assert.notEqual(pretty, row.rules, 'pretty-printed rules differ textually from the stored string');
    h.sql.prepare(`UPDATE sessions SET rules = ? WHERE id = ?`).run(pretty, sid);
    const r2 = await log(crypto.randomUUID());
    assert.equal(r2.status, 200, `log after rules re-serialization: ${JSON.stringify(r2.data).slice(0, 200)}`);
    const fin = await post({action: 'finish', sessionId: sid});
    assert.equal(fin.status, 200, `finish after rules re-serialization: ${JSON.stringify(fin.data).slice(0, 200)}`);
  } finally { h.close(); }
});

// An unrelated swap uses its own load history but is not a training-max lift.
test('M2: unrelated swap uses its own weight without creating a training max', async () => {
  const {h, post, mk, active, insertSet} = await setup();
  try {
    assert.equal((await mk('m2-squat', 'Squat', false, 'total load')).status, 200);
    assert.equal((await mk('m2-press', 'Press', false, 'total load')).status, 200);
    // History for the swap target: 100x5 x3.
    let sid = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sid, name: 'Press history', plan: ['m2-press']})).status, 200);
    for (let i = 0; i < 3; i++) insertSet(sid, 'm2-press', 100, 5);
    assert.equal((await post({action: 'finish', sessionId: sid})).status, 200);

    const routine = {name: 'M2', notes: '', constraints: [], program: {id: 'm2-cycle', lifts: [
      {workoutId: 'm2-w', variantId: 'm2-squat', profile: 'athletic', trainingMax: 200, intensity: 0.8},
    ]}, workouts: [{id: 'm2-w', name: 'M2 day', notes: '', timeLimitMinutes: null,
      exercises: [{variantId: 'm2-squat', sets: 4, minReps: 3, maxReps: 3, targetRir: 2}]}]};
    assert.equal((await post({action: 'save_routine', requestId: crypto.randomUUID(), expectedRevision: 0, reason: 'm2', routine})).status, 200);
    sid = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sid, name: 'Swap day', plan: ['m2-squat'], workoutId: 'm2-w', expectedRoutineRevision: 1})).status, 200);
    assert.equal((await active()).rules.program.lifts.find((l) => l.variantId === 'm2-squat').weight.both, 160, 'squat starts at 80% of TM 200');
    assert.equal((await post({action: 'swap_variant', sessionId: sid, from: 'm2-squat', to: 'm2-press', force: true})).status, 200);
    const lift = (await active()).rules.program.lifts.find((l) => l.variantId === 'm2-press');
    // Own history is 100x5 @ 1 RIR; the substitute is prescribed 8 reps
    // @ 2 RIR, so calibration converts it (100 * 36/40 = 90) rather than
    // copying 100 verbatim or inheriting the squat's 160.
    assert.equal(lift.weight.both, 90, 'weight comes from the new variant history, converted to its rep scheme');
    assert.deepEqual(lift.trainingMax, {});
    assert.equal(lift.intensity,null);
    assert.equal(lift.profile,'controlled');
    assert.equal((await post({action: 'finish', sessionId: sid})).status, 200);
  } finally { h.close(); }
});

// M6 (error surfacing) — the supersets branch swallowed template-save
// failures with console.error only. Forcing the save to fail (a routine
// exercise deleted from the catalog) must now return an error, while the
// session pairing itself stays saved.
test('M6: superset template-save failure surfaces as an error', async () => {
  const {h, post, mk, active} = await setup();
  try {
    for (const [id, name] of [['m6-a', 'A'], ['m6-b', 'B'], ['m6-c', 'C']])
      assert.equal((await mk(id, name, false, 'total load')).status, 200, `create ${id}`);
    const routine = {name: 'M6', notes: '', constraints: [], program: {id: 'm6-cycle', lifts: [
      {workoutId: 'm6-w', variantId: 'm6-a', profile: 'accessory', startingWeight: 50},
      {workoutId: 'm6-w', variantId: 'm6-b', profile: 'accessory', startingWeight: 50},
      {workoutId: 'm6-w', variantId: 'm6-c', profile: 'accessory', startingWeight: 50},
    ]}, workouts: [{id: 'm6-w', name: 'M6 day', notes: '', timeLimitMinutes: null,
      exercises: [
        {variantId: 'm6-a', sets: 3, minReps: 8, maxReps: 10, targetRir: 1},
        {variantId: 'm6-b', sets: 3, minReps: 8, maxReps: 10, targetRir: 1},
        {variantId: 'm6-c', sets: 3, minReps: 8, maxReps: 10, targetRir: 1},
      ],
      supersets: [['m6-a', 'm6-b']],
      contrast: {pair: ['m6-a', 'm6-b'], restAfterFirst: 60, restAfterSecond: 120}}]};
    assert.equal((await post({action: 'save_routine', requestId: crypto.randomUUID(), expectedRevision: 0, reason: 'm6', routine})).status, 200);
    const sid = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sid, name: 'M6 day', plan: ['m6-a', 'm6-b', 'm6-c'], workoutId: 'm6-w', expectedRoutineRevision: 1})).status, 200);
    h.sql.prepare(`DELETE FROM variants WHERE id = ?`).run('m6-c');
    const r = await post({action: 'supersets', sessionId: sid, supersets: [['m6-a', 'm6-c']], expectedSupersets: [['m6-a', 'm6-b']]});
    assert.notEqual(r.status, 200, 'template failure must not return success');
    assert.match(r.data.error, /routine template could not be updated/, `error names the template failure: ${r.data.error}`);
    assert.deepEqual((await active()).rules.supersets, [['m6-a', 'm6-c']], 'session pairing was saved before the template failed');
    assert.equal((await post({action: 'finish', sessionId: sid})).status, 200);
  } finally { h.close(); }
});

// M6 (contrast clearing) — unpairing a contrast pair left contrast in
// place, so its rest timer kept firing for a pairing that no longer exists.
test('M6: unpairing a contrast pair clears contrast in the session and the template', async () => {
  const {h, post, mk, active, routineOf} = await setup();
  try {
    for (const [id, name] of [['m6x-a', 'A'], ['m6x-b', 'B']])
      assert.equal((await mk(id, name, false, 'total load')).status, 200, `create ${id}`);
    const routine = {name: 'M6x', notes: '', constraints: [], program: {id: 'm6x-cycle', lifts: [
      {workoutId: 'm6x-w', variantId: 'm6x-a', profile: 'accessory', startingWeight: 50},
      {workoutId: 'm6x-w', variantId: 'm6x-b', profile: 'accessory', startingWeight: 50},
    ]}, workouts: [{id: 'm6x-w', name: 'M6x day', notes: '', timeLimitMinutes: null,
      exercises: [
        {variantId: 'm6x-a', sets: 3, minReps: 8, maxReps: 10, targetRir: 1},
        {variantId: 'm6x-b', sets: 3, minReps: 8, maxReps: 10, targetRir: 1},
      ],
      supersets: [['m6x-a', 'm6x-b']],
      contrast: {pair: ['m6x-a', 'm6x-b'], restAfterFirst: 60, restAfterSecond: 120}}]};
    assert.equal((await post({action: 'save_routine', requestId: crypto.randomUUID(), expectedRevision: 0, reason: 'm6x', routine})).status, 200);
    const sid = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sid, name: 'M6x day', plan: ['m6x-a', 'm6x-b'], workoutId: 'm6x-w', expectedRoutineRevision: 1})).status, 200);
    assert.deepEqual((await active()).rules.contrast.pair, ['m6x-a', 'm6x-b']);
    const r = await post({action: 'supersets', sessionId: sid, supersets: [], expectedSupersets: [['m6x-a', 'm6x-b']]});
    assert.equal(r.status, 200, `unpair: ${JSON.stringify(r.data).slice(0, 200)}`);
    const s = await active();
    assert.deepEqual(s.rules.supersets, []);
    assert.equal(s.rules.contrast, undefined, 'contrast cleared from the session when its pair is unpaired');
    const w = (await routineOf()).workouts.find((x) => x.id === 'm6x-w');
    assert.deepEqual(w.supersets, []);
    assert.equal(w.contrast, undefined, 'contrast cleared from the template too');
    assert.equal((await post({action: 'finish', sessionId: sid})).status, 200);
  } finally { h.close(); }
});

// Bug 6 (LOW) — the Lower B notes still said jumps first after the list
// was reordered to sprints/COD first.
test('Lower B routine notes describe the sprint-first order', () => {
  const {routine} = JSON.parse(readFileSync(new URL('./fixtures/routine-research.json', import.meta.url), 'utf8'));
  const lb = routine.workouts.find((w) => w.id === 'lower-b');
  assert.deepEqual(lb.exercises.slice(0, 2).map((e) => e.variantId), ['program-accel-sprint', 'program-cod-drill'], 'sprints/COD lead the list');
  assert.match(lb.notes, /Sprints and change-of-direction first/, 'notes say sprints first');
  assert.doesNotMatch(lb.notes, /Jumps and unilateral strength-speed first/, 'stale jumps-first text is gone');
});
