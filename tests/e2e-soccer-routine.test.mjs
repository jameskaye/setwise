import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {accountHarness} from './account-harness.mjs';

// End-to-end: the real new routine (built from /tmp/routine-new.json) saves
// cleanly, starts Lower A and Lower B with the right prescriptions, and
// leaves the upper-body workouts exactly as they were.
test('e2e: real soccer routine saves and prescribes correctly', async () => {
  const h = await accountHarness();
  try {
    const cookie = (await h.login(h.loginKey)).headers.get('set-cookie').split(';')[0];
    const read = async () => (await h.call('/api/workout', cookie)).json();
    const post = (a) => h.call('/api/workout', cookie, a);
    const active = async () => (await read()).sessions.find(s => s.status === 'active');

    // The production variant ids used by the new routine must exist.
    const mk = (id, name, unilateral, loadMode, minReps, maxReps, sets) =>
      post({action:'variant', id, exerciseId:'', baseName:name, name, equipment:'Barbell', unilateral, loadMode, increment:5, minReps, maxReps, defaultSets:sets});
    const variants = [
      ['program-front-squat', 'Front squat', false, 'total load', 3, 3, 4],
      ['program-vertical-jump', 'Standing vertical jump', false, 'total load', 3, 3, 4],
      ['program-barbell-rdl', 'Barbell Romanian deadlift', false, 'total load', 6, 6, 3],
      ['program-bulgarian-split-squat', 'Bulgarian split squat', true, 'per dumbbell', 6, 6, 2],
      ['program-standing-calf-raise', 'Standing calf raise', false, 'total load', 8, 8, 3],
      ['program-copenhagen', 'Short-lever Copenhagen hip raise', true, 'total load', 20, 20, 2],
      ['program-accel-sprint', 'Acceleration sprint (10 m)', false, 'total load', 1, 1, 4],
      ['program-cod-drill', 'Change-of-direction drill', false, 'total load', 1, 1, 4],
      ['program-broad-jump', 'Standing broad jump', false, 'total load', 3, 3, 3],
      ['program-skater-bound', 'Lateral skater bound', true, 'total load', 3, 3, 3],
      ['program-pogo-jump', 'Pogo jump', false, 'total load', 10, 10, 3],
      ['program-lateral-lunge', 'Weighted lateral lunge', true, 'per dumbbell', 6, 6, 3],
      ['program-nordic-curl', 'Assisted Nordic hamstring curl', false, 'total load', 4, 4, 2],
      ['program-seated-calf', 'Seated single-leg dumbbell calf raise', true, 'per dumbbell', 10, 10, 3],
      // Upper body (unchanged): only the variants the preservation check needs.
      ['program-barbell-bench', 'Barbell bench press', false, 'total load', 4, 6, 5],
      ['program-pendlay-row', 'Pendlay row', false, 'total load', 6, 8, 4],
      ['program-barbell-overhead-press', 'Barbell overhead press', false, 'total load', 6, 10, 4],
      ['seed-8c4d608fb9d28bfbf4038cca-lateral', 'Dumbbell lateral raise', false, 'per dumbbell', 12, 20, 3],
      ['program-dead-bug', 'Dead bug', false, 'total load', 8, 12, 2],
      ['program-smith-shoulder-press', 'Smith shoulder press', false, 'total load', 6, 10, 5],
      ['seed-8c4d608fb9d28bfbf4038cca-bench', 'Dumbbell bench press', false, 'per dumbbell', 6, 10, 4],
      ['seed-8c4d608fb9d28bfbf4038cca-row', 'Single-arm dumbbell row', true, 'per dumbbell', 8, 12, 4],
      ['program-reverse-crunch', 'Reverse crunch', false, 'total load', 10, 15, 3],
      ['program-smith-bench', 'Smith bench press', false, 'total load', 6, 10, 4],
      ['program-smith-row', 'Smith row', false, 'total load', 8, 12, 4],
    ];
    for (const [id, name, uni, load, min, max, sets] of variants)
      assert.equal((await mk(id, name, uni, load, min, max, sets)).status, 200, `create ${id}`);

    const {routine} = JSON.parse(readFileSync('/tmp/routine-new.json', 'utf8'));
    // The test DB starts at week 1, so the block starts at week 1 here.
    routine.program.athleticBlock.startWeek = 1;
    const save = await post({action:'save_routine', requestId:crypto.randomUUID(), expectedRevision:0, reason:'soccer routine e2e', routine});
    assert.equal(save.status, 200, 'new routine saves against the new schema');

    // Lower A: order, front squat 205, contrast pair, jump bodyweight.
    let sid = crypto.randomUUID();
    assert.equal((await post({action:'start', id:sid, name:'Lower Body A', plan:routine.workouts.find(w=>w.id==='lower-a').exercises.map(e=>e.variantId), workoutId:'lower-a', expectedRoutineRevision:1})).status, 200);
    let s = await active();
    assert.deepEqual(s.plan, ['program-front-squat','program-vertical-jump','program-barbell-rdl','program-bulgarian-split-squat','program-standing-calf-raise','program-copenhagen'], 'Lower A order matches the brief');
    assert.deepEqual(s.rules.contrast, {pair:['program-front-squat','program-vertical-jump'], restAfterFirst:60, restAfterSecond:120});
    const lifts = Object.fromEntries(s.rules.program.lifts.map(l => [l.variantId, l]));
    assert.equal(lifts['program-front-squat'].weight.both, 205, 'front squat 205 for triples');
    assert.equal(lifts['program-front-squat'].sets, 4);
    assert.equal(lifts['program-vertical-jump'].weight.both, 0, 'jump is bodyweight');
    assert.equal(lifts['program-vertical-jump'].sets, 2, 'weeks 1-2 reduced plyo volume');
    assert.equal(lifts['program-barbell-rdl'].weight.both, 205, 'RDL starts at 205');
    assert.equal(lifts['program-bulgarian-split-squat'].weight.left, 40, 'Bulgarian 40 per dumbbell');
    assert.equal(lifts['program-standing-calf-raise'].weight.both, 135);
    assert.equal(lifts['program-copenhagen'].reps, 20, 'Copenhagen 20s hold');
    assert.equal(lifts['program-copenhagen'].sets, 2);
    // Cues ride along on the prescriptions.
    const fsRx = s.prescriptions.find(p => p.variantId === 'program-front-squat');
    assert.ok(fsRx.cues?.length >= 2, 'front squat cues present');
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);

    // Lower B: order and bodyweight/timed work.
    sid = crypto.randomUUID();
    assert.equal((await post({action:'start', id:sid, name:'Lower Body B', plan:routine.workouts.find(w=>w.id==='lower-b').exercises.map(e=>e.variantId), workoutId:'lower-b', expectedRoutineRevision:1})).status, 200);
    s = await active();
    assert.deepEqual(s.plan, ['program-accel-sprint','program-cod-drill','program-broad-jump','program-skater-bound','program-pogo-jump','program-lateral-lunge','program-nordic-curl','program-seated-calf'], 'Lower B order matches the brief');
    const lb = Object.fromEntries(s.rules.program.lifts.map(l => [l.variantId, l]));
    assert.equal(lb['program-accel-sprint'].sets, 2, 'sprints reduced to 2 in weeks 1-2');
    assert.equal(lb['program-accel-sprint'].weight.both, 0, 'sprints are bodyweight');
    assert.equal(lb['program-broad-jump'].weight.both, 0);
    assert.equal(lb['program-pogo-jump'].reps, 10, 'pogo = 10 ground contacts');
    assert.equal(lb['program-lateral-lunge'].weight.left, 30, 'lateral lunge 30 per dumbbell');
    assert.equal(lb['program-nordic-curl'].weight.both, 0, 'Nordic is bodyweight, no load added');
    assert.equal(lb['program-seated-calf'].sets, 3);
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);

    // Upper A still prescribes from the SBS tables (bench TM 250, week 1).
    sid = crypto.randomUUID();
    const upperA = routine.workouts.find(w=>w.id==='upper-a');
    assert.equal((await post({action:'start', id:sid, name:'Upper A', plan:upperA.exercises.map(e=>e.variantId), workoutId:'upper-a', expectedRoutineRevision:1})).status, 200);
    s = await active();
    const bench = s.rules.program.lifts.find(l => l.variantId === 'program-barbell-bench');
    assert.equal(bench.profile, 'main', 'bench still main profile');
    assert.equal(bench.trainingMax.both, 250, 'bench TM unchanged');
    assert.equal(bench.weight.both, 175, 'week 1: 70% of 250');
    assert.equal(bench.reps, 10, 'week 1: 10 reps');
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);
  } finally { h.close(); }
});
