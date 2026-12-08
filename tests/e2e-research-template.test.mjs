import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {accountHarness} from './account-harness.mjs';

// End-to-end: the research template's weekly dose and guardrails hold in the
// real routine — ~6-7 heavy lower sets, ~35-50 gym plyo contacts, the Friday
// bench followed by plyo push-ups as a sequential block (no contrast
// pairing), and the bench TM isolated from the Smith bench.
test('e2e: research-template weekly dose, Friday sequential block, bench isolation', async () => {
  const h = await accountHarness();
  try {
    const cookie = (await h.login(h.loginKey)).headers.get('set-cookie').split(';')[0];
    const read = async () => (await h.call('/api/workout', cookie)).json();
    const post = (a) => h.call('/api/workout', cookie, a);
    const active = async () => (await read()).sessions.find(s => s.status === 'active');

    const {routine} = JSON.parse(readFileSync(new URL('./fixtures/routine-research.json', import.meta.url), 'utf8'));

    // --- Weekly dose, computed from the saved routine itself. ---
    const lifts = routine.program.lifts;
    const byId = Object.fromEntries(routine.workouts.map(w => [w.id, w]));
    // Heavy lower sets (>=80%): front squat (athletic, intensity 0.8) + RDL.
    const heavyLower = lifts
      .filter(l => l.workoutId === 'lower-a' && ((l.profile === 'athletic' && l.intensity >= 0.8) || (l.profile === 'accessory' && l.variantId === 'program-barbell-rdl')))
      .reduce((n, l) => n + byId[l.workoutId].exercises.find(e => e.variantId === l.variantId).sets, 0);
    assert.equal(heavyLower, 7, 'weekly heavy lower sets: front squat 4 + RDL 3 = 7 (>=80%)');
    // Gym plyo contacts: lower-body jump contacts only (vertical jump,
    // trap-bar jump, broad jump, skater bounds). The Nordic curl and plyo
    // push-up are plyometric profile but are not jump/landing contacts on
    // the lower-body tendons, so they are not in this count.
    const jumpIds = ['program-vertical-jump', 'program-trap-bar-jump', 'program-broad-jump', 'program-skater-bound'];
    const contacts = lifts
      .filter(l => jumpIds.includes(l.variantId))
      .reduce((n, l) => {
        const ex = byId[l.workoutId].exercises.find(e => e.variantId === l.variantId);
        const sides = l.variantId === 'program-skater-bound' ? 2 : 1;
        return n + ex.sets * ex.minReps * sides;
      }, 0);
    assert.ok(contacts >= 35 && contacts <= 50, `weekly gym plyo contacts ${contacts} within 35-50`);
    assert.equal(contacts, 45, 'plyo contacts: CMJ 12 + trap-bar 12 + broad 9 + skater 12 = 45');

    // --- Bench isolation: no linked variants on the Friday bench, so Smith
    // clearances can never inflate the barbell bench TM again. ---
    const fridayBench = lifts.find(l => l.workoutId === 'upper-a' && l.variantId === 'program-barbell-bench');
    assert.equal(fridayBench.linkedVariants, undefined, 'Friday bench has no linked variants');
    assert.equal(fridayBench.trainingMax, 250, 'bench TM from real history, not a link');
    assert.equal(fridayBench.intensity, 0.82, 'bench intensity 82% for triples');

    // --- Copenhagen is reps (Harøy), not holds, on both days. ---
    for (const wid of ['lower-a', 'upper-b']) {
      const cp = lifts.find(l => l.workoutId === wid && l.variantId === 'program-copenhagen');
      assert.equal(cp.profile, 'controlled', 'Copenhagen is controlled (reps)');
      const ex = byId[wid].exercises.find(e => e.variantId === 'program-copenhagen');
      assert.equal(ex.minReps, 5, 'Copenhagen 5 reps per side');
      assert.equal(ex.sets, 2, 'Copenhagen 2 sets per side');
    }

    // --- No knee-flexion eccentric work on Thursday: the sliding leg curl
    // is out (James: RDL is enough hamstring work) and the Nordic was never
    // in — no machine. Both variants stay in the catalog, in no workout.
    // Trade-off, stated plainly: this removes the only knee-flexion
    // eccentric dose; if a hamstring strain appears, re-add it first.
    assert.equal(lifts.filter(l => l.variantId === 'program-nordic-curl').length, 0, 'Nordic curl is in no workout (no machine)');
    assert.equal(lifts.filter(l => l.variantId === 'program-sliding-leg-curl').length, 0, 'sliding leg curl is in no workout (RDL is enough hamstring work)');

    // --- Save and start the Friday session: bench first, then plyo
    // push-ups as a sequential block — no contrast pairing, no superset
    // pairing, no 4-min rest. The save validates the whole routine, so
    // every variant it references must exist.
    const mk = (id, name, unilateral, loadMode, increment, minReps, maxReps, sets) =>
      post({action:'variant', id, exerciseId:'', baseName:name, name, equipment:'Barbell', unilateral, loadMode, increment, minReps, maxReps, defaultSets:sets});
    for (const [id, name, uni, load, inc, min, max, sets] of [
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
      ['program-barbell-bench', 'Barbell bench press', false, 'total load', 5, 3, 5, 3],
      ['program-thoracic-rotation', 'Open-book thoracic rotation', true, 'total load', 1, 30, 30, 3],
      ['program-plyo-pushup', 'Plyometric push-up', false, 'total load', 5, 3, 5, 3],
      ['program-pendlay-row', 'Pendlay row', false, 'total load', 5, 6, 8, 3],
      ['program-incline-db-press', 'Incline dumbbell bench press', false, 'per dumbbell', 5, 8, 10, 2],
      ['seed-8c4d608fb9d28bfbf4038cca-lateral', 'Dumbbell lateral raise', false, 'per dumbbell', 2.5, 10, 12, 2],
      ['seed-8c4d608fb9d28bfbf4038cca-curl', 'Dumbbell curl', false, 'per dumbbell', 2.5, 10, 12, 2],
      ['program-dead-bug', 'Dead bug', false, 'total load', 1, 8, 12, 2],
      ['seed-8c4d608fb9d28bfbf4038cca-bench', 'Dumbbell bench press', false, 'per dumbbell', 5, 8, 10, 3],
      ['seed-8c4d608fb9d28bfbf4038cca-row', 'Single-arm dumbbell row', true, 'per dumbbell', 5, 8, 10, 3],
      ['program-smith-shoulder-press', 'Smith shoulder press', false, 'total load', 5, 6, 8, 2],
      ['program-pullup', 'Weighted pull-up', false, 'total load', 2.5, 6, 8, 2],
      ['program-spanish-squat', 'Spanish squat', false, 'total load', 1, 45, 45, 3],
      ['program-reverse-crunch', 'Reverse crunch', false, 'total load', 1, 10, 15, 3],
      ['program-smith-bench', 'Smith bench press', false, 'total load', 5, 6, 10, 4],
      ['program-smith-row', 'Smith row', false, 'total load', 5, 8, 12, 4],
      ['program-barbell-overhead-press', 'Barbell overhead press', false, 'total load', 5, 6, 10, 4],
    ]) assert.equal((await mk(id, name, uni, load, inc, min, max, sets)).status, 200, `create ${id}`);

    routine.program.athleticBlock.startWeek = 1;
    const save = await post({action:'save_routine', requestId:crypto.randomUUID(), expectedRevision:0, reason:'research template e2e', routine});
    assert.equal(save.status, 200, 'routine saves');

    const sid = crypto.randomUUID();
    const plan = routine.workouts.find(w => w.id === 'upper-a').exercises.map(e => e.variantId);
    assert.equal((await post({action:'start', id:sid, name:'Upper A', plan, workoutId:'upper-a', expectedRoutineRevision:1})).status, 200, 'start Friday');
    const s = await active();
    assert.equal(s.rules.contrast, undefined, 'no contrast pairing on Friday: plyo push-ups follow the bench as a block');
    assert.deepEqual(s.rules.supersets, [['seed-8c4d608fb9d28bfbf4038cca-lateral','program-dead-bug'],['program-barbell-bench','program-thoracic-rotation']], 'the lateral/dead-bug superset plus the bench/thoracic-rotation rest-period filler; bench and plyo are sequential, not paired');
    const liftsOf = Object.fromEntries(s.rules.program.lifts.map(l => [l.variantId, l]));
    assert.equal(liftsOf['program-barbell-bench'].weight.both, 205, 'bench 205 for triples');
    assert.equal(liftsOf['program-barbell-bench'].sets, 3, 'bench 3 sets — no contrast pair, so the pair-together cap does not apply');
    assert.equal(liftsOf['program-plyo-pushup'].weight.both, 0, 'plyo push-up is bodyweight');
    assert.equal(liftsOf['program-plyo-pushup'].sets, 2, 'plyo push-up 3x3-5, reduced to 2 sets in weeks 1-2');
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);
  } finally { h.close(); }
});
