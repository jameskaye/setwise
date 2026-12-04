import test from 'node:test';
import assert from 'node:assert/strict';
import {accountHarness} from './account-harness.mjs';

// End-to-end: the soccer athletic block — contrast pair sequencing, metric
// recording (formal vs training, hand vs electronic), derived front-squat
// e1RM, and the readiness check-in.
test('e2e: athletic block — contrast pair, metrics, readiness', async () => {
  const h = await accountHarness();
  try {
    const cookie = (await h.login(h.loginKey)).headers.get('set-cookie').split(';')[0];
    const read = async () => (await h.call('/api/workout', cookie)).json();
    const post = (a) => h.call('/api/workout', cookie, a);
    const active = async () => (await read()).sessions.find(s => s.status === 'active');

    // Variants for the athletic lower body.
    const mk = (id, name, unilateral, minReps, maxReps, sets) =>
      post({action:'variant', id, exerciseId:'', baseName:name, name, equipment:'Bodyweight/Barbell', unilateral, loadMode:'total load', increment:5, minReps, maxReps, defaultSets:sets});
    for (const [id, name, uni, min, max, sets] of [
      ['program-front-squat', 'Front squat', false, 3, 3, 4],
      ['program-vertical-jump', 'Standing vertical jump', false, 3, 3, 4],
      ['program-broad-jump', 'Standing broad jump', false, 3, 3, 3],
      ['program-accel-sprint', 'Acceleration sprint (10 m)', false, 1, 1, 4],
    ]) assert.equal((await mk(id, name, uni, min, max, sets)).status, 200);

    const routine = {name:'Athletic test', notes:'', constraints:[], program:{id:'ath-cycle', athleticBlock:{startWeek:1, length:8, deloadWeek:5}, lifts:[
      {workoutId:'la', variantId:'program-front-squat', profile:'athletic', trainingMax:255, intensity:0.8},
      {workoutId:'la', variantId:'program-vertical-jump', profile:'plyometric'},
      {workoutId:'lb', variantId:'program-broad-jump', profile:'plyometric'},
      {workoutId:'lb', variantId:'program-accel-sprint', profile:'sprint'},
    ]}, workouts:[
      {id:'la', name:'Lower A', notes:'', timeLimitMinutes:50, exercises:[
        {variantId:'program-front-squat', sets:4, minReps:3, maxReps:3, targetRir:2},
        {variantId:'program-vertical-jump', sets:4, minReps:3, maxReps:3, targetRir:0}],
        supersets:[['program-front-squat','program-vertical-jump']],
        contrast:{pair:['program-front-squat','program-vertical-jump'], restAfterFirst:60, restAfterSecond:120}},
      {id:'lb', name:'Lower B', notes:'', timeLimitMinutes:50, exercises:[
        {variantId:'program-broad-jump', sets:3, minReps:3, maxReps:3, targetRir:0},
        {variantId:'program-accel-sprint', sets:4, minReps:1, maxReps:1, targetRir:0}]},
    ]};
    assert.equal((await post({action:'save_routine', requestId:crypto.randomUUID(), expectedRevision:0, reason:'athletic e2e', routine})).status, 200);

    // Start Lower A: front squat 205 (80% of TM 255), jump bodyweight, contrast pair present.
    let sid = crypto.randomUUID();
    assert.equal((await post({action:'start', id:sid, name:'Lower A', plan:['program-front-squat','program-vertical-jump'], workoutId:'la', expectedRoutineRevision:1})).status, 200);
    let s = await active();
    assert.deepEqual(s.rules.contrast, {pair:['program-front-squat','program-vertical-jump'], restAfterFirst:60, restAfterSecond:120}, 'contrast pair with rest periods in session rules');
    assert.deepEqual(s.rules.supersets, [['program-front-squat','program-vertical-jump']], 'contrast pair is also a superset for sequencing');
    const fs = s.rules.program.lifts.find(l => l.variantId === 'program-front-squat');
    assert.equal(fs.trainingMax.both, 255, 'front squat TM seeded from real performance');
    assert.equal(fs.weight.both, 205, '80% of 255 for triples');
    assert.equal(fs.sets, 4);
    const vj = s.rules.program.lifts.find(l => l.variantId === 'program-vertical-jump');
    assert.equal(vj.weight.both, 0, 'vertical jump is bodyweight');
    assert.equal(vj.sets, 2, 'weeks 1-2 run reduced plyometric volume');

    // Readiness check-in on the active session.
    assert.equal((await post({action:'readiness', sessionId:sid, ankle:2, patellar:1, adductor:0, fatigue:3, readiness:7, note:'ankle a little stiff'})).status, 200);
    s = await active();
    assert.equal(s.rules.readiness.readiness, 7, 'readiness stored on the session');
    assert.equal(s.rules.readiness.ankle, 2, 'ankle discomfort recorded');

    // Log a front squat set: derives a front-squat-e1rm metric attempt.
    assert.equal((await post({action:'log', id:crypto.randomUUID(), sessionId:sid, variantId:'program-front-squat', weight:205, reps:3, rir:2, side:'both', type:'working', painLocation:'', painSeverity:0, note:''})).status, 200);
    // Log a vertical jump set with a measured best height.
    assert.equal((await post({action:'log', id:crypto.randomUUID(), sessionId:sid, variantId:'program-vertical-jump', weight:0, reps:3, rir:null, side:'both', type:'working', painLocation:'', painSeverity:0, note:'', measure:28})).status, 200);
    let ctx = await read();
    const e1rm = ctx.metricAttempts.filter(a => a.metricId === 'front-squat-e1rm');
    assert.equal(e1rm.length, 1, 'one derived e1RM attempt from the squat set');
    assert.equal(Math.round(e1rm[0].value), 226, 'Epley(205,3) ≈ 226');
    const vjAttempts = ctx.metricAttempts.filter(a => a.metricId === 'vertical-jump');
    assert.equal(vjAttempts.length, 1, 'jump height recorded with the set');
    assert.equal(vjAttempts[0].value, 28, 'best jump 28 in');
    assert.equal(vjAttempts[0].formal, false, 'training attempt, not a formal test');

    // Formal broad-jump test establishes the baseline; a later training
    // jump can beat it without moving the baseline.
    assert.equal((await post({action:'record_metric', id:crypto.randomUUID(), metricId:'broad-jump', value:96, unit:'in', formal:true, side:'both', note:'first formal test'})).status, 200);
    assert.equal((await post({action:'record_metric', id:crypto.randomUUID(), metricId:'broad-jump', value:100, unit:'in', formal:false, side:'both'})).status, 200);
    // Sprint times keep their timing method: hand vs electronic are never merged.
    assert.equal((await post({action:'record_metric', id:crypto.randomUUID(), metricId:'sprint-10m', value:1.85, unit:'s', timingMethod:'hand', formal:true, side:'both'})).status, 200);
    assert.equal((await post({action:'record_metric', id:crypto.randomUUID(), metricId:'sprint-10m', value:1.92, unit:'s', timingMethod:'electronic', formal:false, side:'both'})).status, 200);
    ctx = await read();
    const bj = ctx.metricSummaries.find(m => m.metricId === 'broad-jump');
    assert.equal(bj.baseline, 96, 'baseline comes only from the formal test');
    assert.equal(bj.lifetimeBest, 100, 'training jump can set the lifetime best');
    assert.equal(bj.latestFormal, 96, 'latest formal test is still the baseline');
    assert.equal(bj.attempts, 2);
    const sp = ctx.metricSummaries.find(m => m.metricId === 'sprint-10m');
    assert.equal(sp.baseline, 1.85, 'hand-timed formal baseline');
    assert.equal(sp.lifetimeBest, 1.85, 'lower is better: 1.85 beats 1.92');
    const spAttempts = ctx.metricAttempts.filter(a => a.metricId === 'sprint-10m');
    assert.deepEqual(spAttempts.map(a => a.timingMethod).sort(), ['electronic', 'hand'], 'timing method stored per attempt');
    const vjSum = ctx.metricSummaries.find(m => m.metricId === 'vertical-jump');
    assert.equal(vjSum.baseline, null, 'no baseline until a formal test exists — never fabricated');
    assert.equal(vjSum.lifetimeBest, 28);
    assert.equal((await post({action:'finish', sessionId:sid})).status, 200);
  } finally { h.close(); }
});
