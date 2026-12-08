import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {accountHarness} from './account-harness.mjs';

// End-to-end: the real research-template routine (built from
// tests/fixtures/routine-research.json, a snapshot of the production
// routine) saves cleanly, starts all four workouts with
// the right prescriptions, and the bench TM is not inflated by any link.
test('e2e: real research-template routine saves and prescribes correctly', async () => {
  const h = await accountHarness();
  try {
    const cookie = (await h.login(h.loginKey)).headers.get('set-cookie').split(';')[0];
    const read = async () => (await h.call('/api/workout', cookie)).json();
    const post = (a) => h.call('/api/workout', cookie, a);
    const active = async () => (await read()).sessions.find(s => s.status === 'active');

    // The production variant ids used by the new routine must exist.
    const mk = (id, name, unilateral, loadMode, increment, minReps, maxReps, sets) =>
      post({action:'variant', id, exerciseId:'', baseName:name, name, equipment:'Barbell', unilateral, loadMode, increment, minReps, maxReps, defaultSets:sets});
    const variants = [
      ['program-front-squat', 'Front squat', false, 'total load', 5, 3, 3, 4],
      ['program-ankle-mobility', 'Knee-to-wall ankle stretch', true, 'total load', 1, 30, 30, 4],
      ['program-vertical-jump', 'Standing vertical jump', false, 'total load', 5, 3, 3, 4],
      ['program-barbell-rdl', 'Barbell Romanian deadlift', false, 'total load', 5, 5, 5, 3],
      ['program-sliding-leg-curl', 'Sliding leg curl', false, 'total load', 1, 8, 12, 2],
      ['program-nordic-curl', 'Assisted Nordic hamstring curl', false, 'total load', 5, 5, 5, 2],
      ['program-copenhagen', 'Short-lever Copenhagen hip raise', true, 'total load', 1, 5, 5, 2],
      ['program-single-leg-slant-calf', 'Single-leg slant-board dumbbell calf raise', true, 'total load', 5, 8, 10, 2],
      ['program-trap-bar-jump', 'Trap-bar jump', false, 'total load', 5, 3, 3, 4],
      ['program-broad-jump', 'Standing broad jump', false, 'total load', 5, 3, 3, 3],
      ['program-bulgarian-split-squat', 'Bulgarian split squat', true, 'per dumbbell', 5, 5, 5, 3],
      ['program-accel-sprint', 'Acceleration sprint (10 m)', false, 'total load', 5, 1, 1, 5],
      ['program-cod-drill', 'Change-of-direction drill', false, 'total load', 5, 1, 1, 4],
      ['program-skater-bound', 'Lateral skater bound', true, 'total load', 5, 3, 3, 2],
      ['program-lateral-lunge', 'Weighted lateral lunge', true, 'per dumbbell', 5, 6, 6, 3],
      ['program-single-leg-balance', 'Single-leg balance', true, 'total load', 1, 30, 30, 2],
      // Friday upper contrast + pull.
      ['program-barbell-bench', 'Barbell bench press', false, 'total load', 5, 3, 5, 3],
      ['program-thoracic-rotation', 'Open-book thoracic rotation', true, 'total load', 1, 30, 30, 3],
      ['program-plyo-pushup', 'Plyometric push-up', false, 'total load', 5, 3, 5, 3],
      ['program-pendlay-row', 'Pendlay row', false, 'total load', 5, 6, 8, 3],
      ['program-incline-db-press', 'Incline dumbbell bench press', false, 'per dumbbell', 5, 8, 10, 2],
      ['seed-8c4d608fb9d28bfbf4038cca-lateral', 'Dumbbell lateral raise', false, 'per dumbbell', 2.5, 10, 12, 2],
      ['seed-8c4d608fb9d28bfbf4038cca-curl', 'Dumbbell curl', false, 'per dumbbell', 2.5, 10, 12, 2],
      ['program-dead-bug', 'Dead bug', false, 'total load', 1, 8, 12, 2],
      // Sunday upper hypertrophy + prehab.
      ['seed-8c4d608fb9d28bfbf4038cca-bench', 'Dumbbell bench press', false, 'per dumbbell', 5, 8, 10, 3],
      ['seed-8c4d608fb9d28bfbf4038cca-row', 'Single-arm dumbbell row', true, 'per dumbbell', 5, 8, 10, 3],
      ['program-smith-shoulder-press', 'Smith shoulder press', false, 'total load', 5, 6, 8, 2],
      ['program-pullup', 'Weighted pull-up', false, 'total load', 2.5, 6, 8, 2],
      ['program-spanish-squat', 'Spanish squat', false, 'total load', 1, 45, 45, 3],
      ['program-reverse-crunch', 'Reverse crunch', false, 'total load', 1, 10, 15, 3],
      ['program-smith-bench', 'Smith bench press', false, 'total load', 5, 6, 10, 4],
      ['program-smith-row', 'Smith row', false, 'total load', 5, 8, 12, 4],
      ['program-barbell-overhead-press', 'Barbell overhead press', false, 'total load', 5, 6, 10, 4],
    ];
    for (const [id, name, uni, load, inc, min, max, sets] of variants)
      assert.equal((await mk(id, name, uni, load, inc, min, max, sets)).status, 200, `create ${id}`);

    const {routine} = JSON.parse(readFileSync(new URL('./fixtures/routine-research.json', import.meta.url), 'utf8'));
    // Routine notes match James's real calendar: soccer Sun + Wed, ball
    // practice Tue — not "soccer Mon-Wed".
    assert.doesNotMatch(routine.notes, /Mon-Wed/, 'routine notes no longer say soccer Mon-Wed');
    assert.match(routine.notes, /Sun futsal \+ Wed work league/, 'notes say Sun futsal + Wed work league');
    assert.match(routine.notes, /ball-work practice Tue/, 'notes say ball-work practice Tue');
    // The jumps follow the heavy lift as a block: the template carries a
    // transition cue on each jump exercise and no contrast pairing anywhere.
    const lowerA = routine.workouts.find(w => w.id === 'lower-a');
    const upperA = routine.workouts.find(w => w.id === 'upper-a');
    assert.equal(lowerA.contrast, undefined, 'no contrast pairing in the Lower A template');
    assert.equal(upperA.contrast, undefined, 'no contrast pairing in the Upper A template');
    assert.match(lowerA.exercises.find(e => e.variantId === 'program-vertical-jump').cues.join(' '), /Take a few minutes after your last squat set/, 'vertical jump carries the transition cue');
    assert.match(upperA.exercises.find(e => e.variantId === 'program-plyo-pushup').cues.join(' '), /Take a few minutes after your last bench set/, 'plyo push-up carries the transition cue');
    assert.equal(lowerA.timeLimitMinutes, 50, 'Thursday time limit back to 50 min now the contrast block is gone');
    // The test DB starts at week 1, so the block starts at week 1 here.
    routine.program.athleticBlock.startWeek = 1;
    const save = await post({action:'save_routine', requestId:crypto.randomUUID(), expectedRevision:0, reason:'research template e2e', routine});
    assert.equal(save.status, 200, 'new routine saves against the new schema');

    const startWorkout = async (id, name) => {
      const sid = crypto.randomUUID();
      const plan = routine.workouts.find(w => w.id === id).exercises.map(e => e.variantId);
      assert.equal((await post({action:'start', id:sid, name, plan, workoutId:id, expectedRoutineRevision:1})).status, 200, `start ${id}`);
      return sid;
    };
    const liftsOf = async () => Object.fromEntries((await active()).rules.program.lifts.map(l => [l.variantId, l]));

    // Thursday — Lower A: heavy lower, then the jumps as a block after
    // the squats. Front squat 205, RDL 205, Copenhagen 5 reps (Harøy),
    // single-leg calf 40. No contrast pairing: the squat and the jump are
    // sequential, not alternating, so there is no 4-min rest and no
    // pair-together cap — in block week 1 the squat stays 4 sets while the
    // jump alone is capped to 2 by the reduced plyo volume.
    // No sliding leg curl: RDL is enough hamstring work.
    let sid = await startWorkout('lower-a', 'Lower Body A');
    let s = await active();
    assert.deepEqual(s.plan, ['program-front-squat','program-ankle-mobility','program-vertical-jump','program-barbell-rdl','program-bulgarian-split-squat','program-copenhagen','program-single-leg-slant-calf'], 'Lower A order matches the template (squat first, ankle mobility filler next, then jumps as a block; Bulgarian after RDL, no sliding leg curl)');
    assert.ok(s.plan.indexOf('program-front-squat') < s.plan.indexOf('program-vertical-jump'), 'Thursday lineup is squat then jump, sequential not paired');
    // Rest-period mobility filler: the front squat is supersetted with the
    // knee-to-wall ankle stretch (30s/side, isometric, bodyweight), so the
    // dead rest between squat sets is filled with ankle mobility — the
    // ankle James sprained, and the limiter on his squat depth. It loads
    // no squat musculature, so it cannot compete with squat performance.
    assert.ok((s.rules.supersets ?? []).some(p => p.includes('program-front-squat') && p.includes('program-ankle-mobility')), 'front squat is supersetted with the ankle-mobility filler');
    // Regression: the 4-min contrast rests are gone — no contrast pairing
    // in the session rules, and no superset pairing between squat and jump,
    // so the app never alternates them and never prescribes a 4-min rest.
    assert.equal(s.rules.contrast, undefined, 'no contrast pairing on Thursday: jumps follow the squats as a block');
    assert.ok(!(s.rules.supersets ?? []).some(p => p.includes('program-front-squat') && p.includes('program-vertical-jump')), 'squat and jump are not supersetted');
    let lifts = await liftsOf();
    assert.equal(lifts['program-front-squat'].weight.both, 205, 'front squat 205 for triples');
    assert.equal(lifts['program-front-squat'].sets, 4, 'week 1: squat stays 4 — no contrast pair, so the pair-together cap does not apply');
    assert.equal(lifts['program-ankle-mobility'].profile, 'isometric', 'ankle mobility is a timed hold');
    assert.equal(lifts['program-ankle-mobility'].weight.left, 0, 'ankle mobility is bodyweight (left)');
    assert.equal(lifts['program-ankle-mobility'].weight.right, 0, 'ankle mobility is bodyweight (right)');
    assert.equal(lifts['program-ankle-mobility'].reps, 30, 'ankle mobility 30s per side');
    assert.equal(lifts['program-ankle-mobility'].sets, 4, 'ankle mobility 4 rounds — one filler per squat rest period');
    assert.equal(lifts['program-vertical-jump'].weight.both, 0, 'jump is bodyweight');
    assert.equal(lifts['program-vertical-jump'].sets, 2, 'weeks 1-2 reduced plyo volume');
    assert.equal(lifts['program-barbell-rdl'].weight.both, 205, 'RDL starts at 205');
    assert.equal(lifts['program-barbell-rdl'].sets, 3);
    assert.equal(lifts['program-barbell-rdl'].reps, 5, 'RDL 3x5');
    assert.equal(lifts['program-bulgarian-split-squat'].weight.left, 40, 'Bulgarian 40 per dumbbell on Thursday too');
    assert.equal(lifts['program-bulgarian-split-squat'].sets, 2, 'Bulgarian 2x6/leg on Thursday');
    assert.equal(lifts['program-bulgarian-split-squat'].reps, 6, 'Bulgarian 2x6/leg on Thursday');
    assert.ok(!('program-sliding-leg-curl' in lifts), 'sliding leg curl is out of Lower A (RDL is enough hamstring work)');
    assert.ok(!('program-nordic-curl' in lifts), 'Nordic is out of Lower A (no machine)');
    assert.equal(lifts['program-copenhagen'].reps, 5, 'Copenhagen 2x5/side (Harøy reps, not holds)');
    assert.equal(lifts['program-copenhagen'].sets, 2);
    assert.equal(lifts['program-single-leg-slant-calf'].weight.left, 40, 'single-leg calf 40');
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);

    // Friday — Upper A: heavy bench, then plyo push-ups as a block after
    // the bench. Bench 205 (82% of TM 250), plyo push-up bodyweight.
    // No contrast pairing here either: sequential, no 4-min rest.
    sid = await startWorkout('upper-a', 'Upper A');
    s = await active();
    assert.deepEqual(s.plan, ['program-barbell-bench','program-thoracic-rotation','program-plyo-pushup','program-pendlay-row','program-incline-db-press','seed-8c4d608fb9d28bfbf4038cca-lateral','seed-8c4d608fb9d28bfbf4038cca-curl','program-dead-bug'], 'Upper A order matches the template');
    assert.ok(s.plan.indexOf('program-barbell-bench') < s.plan.indexOf('program-plyo-pushup'), 'Friday lineup is bench then plyo push-ups, sequential not paired');
    assert.equal(s.rules.contrast, undefined, 'no contrast pairing on Friday: plyo push-ups follow the bench as a block');
    assert.ok(!(s.rules.supersets ?? []).some(p => p.includes('program-barbell-bench') && p.includes('program-plyo-pushup')), 'bench and plyo push-ups are not supersetted');
    // Rest-period mobility filler on Friday too: the bench is supersetted
    // with the open-book thoracic rotation (30s/side, isometric,
    // bodyweight). Thoracic extension/rotation is the pressing-posture
    // limiter and the front-rack limiter — and it loads no pressing
    // muscle, so it cannot compete with bench performance.
    assert.ok((s.rules.supersets ?? []).some(p => p.includes('program-barbell-bench') && p.includes('program-thoracic-rotation')), 'bench is supersetted with the thoracic-rotation filler');
    lifts = await liftsOf();
    const bench = lifts['program-barbell-bench'];
    assert.equal(bench.profile, 'athletic', 'bench is athletic profile, not SBS main');
    assert.equal(bench.trainingMax.both, 250, 'bench TM unchanged from real history');
    assert.equal(bench.weight.both, 205, '82% of 250 for triples');
    assert.equal(bench.sets, 3, 'week 1: bench stays 3 — no contrast pair, so the pair-together cap does not apply');
    assert.equal(lifts['program-thoracic-rotation'].profile, 'isometric', 'thoracic rotation is a timed hold');
    assert.equal(lifts['program-thoracic-rotation'].weight.left, 0, 'thoracic rotation is bodyweight (left)');
    assert.equal(lifts['program-thoracic-rotation'].weight.right, 0, 'thoracic rotation is bodyweight (right)');
    assert.equal(lifts['program-thoracic-rotation'].reps, 30, 'thoracic rotation 30s per side');
    assert.equal(lifts['program-thoracic-rotation'].sets, 3, 'thoracic rotation 3 rounds — one filler per bench rest period');
    assert.equal(lifts['program-plyo-pushup'].weight.both, 0, 'plyo push-up is bodyweight');
    assert.equal(lifts['program-plyo-pushup'].sets, 2, 'weeks 1-2 reduced plyo volume');
    assert.equal(lifts['program-pendlay-row'].weight.both, 140, 'Pendlay row 140 from history');
    assert.equal(lifts['program-incline-db-press'].weight.both, 60, 'incline DB press starts at 60');
    assert.equal(lifts['seed-8c4d608fb9d28bfbf4038cca-curl'].weight.both, 35, 'curl 35 from history');
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);

    // Saturday — Lower B: power / sprint / unilateral. Plyo contacts:
    // trap-bar 4x3 (12) + broad 3x3 (9) + skater 2x3/side (12) = 33.
    sid = await startWorkout('lower-b', 'Lower Body B');
    s = await active();
    assert.deepEqual(s.plan, ['program-accel-sprint','program-cod-drill','program-broad-jump','program-trap-bar-jump','program-skater-bound','program-bulgarian-split-squat','program-lateral-lunge','program-single-leg-balance'], 'Lower B order matches the template (sprints/COD first, broad jump before trap-bar jump, fresh horizontal power)');
    assert.ok(s.plan.indexOf('program-broad-jump') < s.plan.indexOf('program-trap-bar-jump'), 'broad jump comes before trap-bar jump on Saturday');
    lifts = await liftsOf();
    assert.equal(lifts['program-trap-bar-jump'].weight.both, 0, 'trap-bar jump is bodyweight/loaded jump, no TM');
    assert.equal(lifts['program-trap-bar-jump'].sets, 2, 'weeks 1-2 reduced plyo volume');
    assert.equal(lifts['program-broad-jump'].weight.both, 0);
    assert.equal(lifts['program-bulgarian-split-squat'].weight.left, 40, 'Bulgarian 40 per dumbbell');
    assert.equal(lifts['program-bulgarian-split-squat'].sets, 3, 'Bulgarian 3x5 on Saturday');
    assert.equal(lifts['program-accel-sprint'].sets, 2, 'sprints reduced to 2 in weeks 1-2');
    assert.equal(lifts['program-accel-sprint'].weight.both, 0, 'sprints are bodyweight');
    assert.equal(lifts['program-skater-bound'].sets, 2, 'skater 2x3/side');
    assert.equal(lifts['program-lateral-lunge'].weight.left, 30, 'lateral lunge 30 per dumbbell');
    assert.equal(lifts['program-single-leg-balance'].reps, 30, 'single-leg balance 30s hold');
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);

    // Sunday — Upper B: hypertrophy + prehab. DB bench 90, DB row 85,
    // Smith OHP 145, pull-up bodyweight, Copenhagen 5, Spanish squat 45s.
    sid = await startWorkout('upper-b', 'Upper B');
    s = await active();
    assert.deepEqual(s.plan, ['seed-8c4d608fb9d28bfbf4038cca-bench','seed-8c4d608fb9d28bfbf4038cca-row','program-smith-shoulder-press','program-pullup','seed-8c4d608fb9d28bfbf4038cca-lateral','seed-8c4d608fb9d28bfbf4038cca-curl','program-copenhagen','program-spanish-squat','program-reverse-crunch'], 'Upper B order matches the template');
    lifts = await liftsOf();
    assert.equal(lifts['seed-8c4d608fb9d28bfbf4038cca-bench'].weight.both, 90, 'DB bench 90 from history');
    assert.equal(lifts['seed-8c4d608fb9d28bfbf4038cca-row'].weight.left, 85, 'DB row 85 from history');
    assert.equal(lifts['program-smith-shoulder-press'].weight.both, 145, 'Smith OHP 145 from history');
    assert.equal(lifts['program-pullup'].weight.both, 0, 'pull-up is bodyweight');
    assert.equal(lifts['program-copenhagen'].reps, 5, 'Copenhagen 2x5 on Sunday too');
    assert.equal(lifts['program-spanish-squat'].reps, 45, 'Spanish squat 45s hold');
    assert.equal(lifts['program-spanish-squat'].sets, 3);
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);
  } finally { h.close(); }
});
