import test from 'node:test';
import assert from 'node:assert/strict';
import {accountHarness} from './account-harness.mjs';

// Regression (Dec 16, 2026): Coach -> Apply added Front squat and Barbell
// RDL to a Lower B session as controlled lifts with empty weight/trainingMax,
// even though both were programmed and previously logged in Lower A. A lift
// can be new to this workout without being new to the athlete.
test('e2e: Coach-added lifts restore program/history loads; new lifts stay blank', async () => {
  const h = await accountHarness();
  try {
    const cookie = (await h.login(h.loginKey)).headers.get('set-cookie').split(';')[0];
    const read = async () => (await h.call('/api/workout', cookie)).json();
    const post = (a) => h.call('/api/workout', cookie, a);
    const museHeaders = {Authorization: 'Bearer ' + h.museKey};
    const museContext = async () => (await h.call('/api/muse', '', undefined, museHeaders)).json();
    const apply = (body) => h.call('/api/muse/apply', '', body, museHeaders);

    const mk = (id, name, loadMode, minReps, maxReps, defaultSets) => post({
      action: 'variant', id, exerciseId: '', baseName: name, name,
      equipment: loadMode === 'machine load' ? 'Machine' : 'Barbell',
      unilateral: false, loadMode, increment: 5, minReps, maxReps, defaultSets,
    });
    assert.equal((await mk('coach-front-squat', 'Coach Front Squat', 'total load', 3, 3, 4)).status, 200);
    assert.equal((await mk('coach-rdl', 'Coach Barbell RDL', 'total load', 5, 5, 3)).status, 200);
    assert.equal((await mk('coach-machine-rdl', 'Coach Machine RDL', 'machine load', 5, 5, 3)).status, 200);
    assert.equal((await mk('coach-new-lift', 'Coach Genuinely New Lift', 'total load', 8, 10, 3)).status, 200);
    assert.equal((await mk('coach-unchanged', 'Coach Unchanged Bench', 'per dumbbell', 8, 10, 3)).status, 200);

    // Exact-variant history. The RDL warmup and the different machine
    // variant must not leak into the barbell RDL prescription.
    const historyId = crypto.randomUUID();
    assert.equal((await post({
      action: 'start', id: historyId, name: 'Coach history',
      plan: ['coach-front-squat', 'coach-rdl', 'coach-machine-rdl'],
    })).status, 200);
    const logHistory = (variantId, weight, reps, type = 'working') => post({
      action: 'log', id: crypto.randomUUID(), sessionId: historyId, variantId,
      weight, reps, rir: 2, side: 'both', type, painLocation: '', painSeverity: 0, note: '',
    });
    assert.equal((await logHistory('coach-machine-rdl', 315, 5)).status, 200);
    assert.equal((await logHistory('coach-front-squat', 215, 3)).status, 200);
    assert.equal((await logHistory('coach-rdl', 135, 5, 'warmup')).status, 200);
    for (let i = 0; i < 3; i++) assert.equal((await logHistory('coach-rdl', 235, 5)).status, 200);
    assert.equal((await post({action: 'finish', sessionId: historyId})).status, 200);

    const routine = {
      name: 'Coach added lift routine', notes: '', constraints: [],
      program: {id: 'coach-added-cycle', lifts: [
        {workoutId: 'lower-a', variantId: 'coach-front-squat', profile: 'athletic', trainingMax: 255, intensity: 0.8},
        {workoutId: 'lower-a', variantId: 'coach-rdl', profile: 'accessory', startingWeight: 205},
        {workoutId: 'lower-b', variantId: 'coach-unchanged', profile: 'accessory', startingWeight: 75},
      ]},
      workouts: [
        {id: 'lower-a', name: 'Lower A', notes: '', timeLimitMinutes: null, exercises: [
          {variantId: 'coach-front-squat', sets: 4, minReps: 3, maxReps: 3, targetRir: 2},
          {variantId: 'coach-rdl', sets: 3, minReps: 5, maxReps: 5, targetRir: 2},
        ]},
        {id: 'lower-b', name: 'Lower B', notes: '', timeLimitMinutes: null, exercises: [
          {variantId: 'coach-unchanged', sets: 3, minReps: 8, maxReps: 10, targetRir: 1},
        ]},
      ],
    };
    assert.equal((await post({
      action: 'save_routine', requestId: crypto.randomUUID(), expectedRevision: 0,
      reason: 'coach added lift regression', routine,
    })).status, 200);

    const sessionId = crypto.randomUUID();
    assert.equal((await post({
      action: 'start', id: sessionId, name: 'Lower B', plan: ['coach-unchanged'],
      workoutId: 'lower-b', expectedRoutineRevision: 1,
    })).status, 200);
    let ctx = await museContext();
    assert.equal(ctx.activeSession.id, sessionId);
    const exercises = [
      {variantId: 'coach-unchanged', sets: 3, minReps: 8, maxReps: 10, targetRir: 1},
      {variantId: 'coach-front-squat', sets: 4, minReps: 3, maxReps: 3, targetRir: 2},
      {variantId: 'coach-rdl', sets: 3, minReps: 5, maxReps: 5, targetRir: 2},
      {variantId: 'coach-new-lift', sets: 3, minReps: 8, maxReps: 10, targetRir: 2},
    ];
    const applied = await apply({
      requestId: crypto.randomUUID(), sessionId,
      expectedConfiguration: ctx.activeSession.configurationVersion,
      reason: 'Add front squat, RDL, and a new lift',
      workout: {name: 'Lower B', exercises},
    });
    assert.equal(applied.status, 200);

    const activeLift = async (variantId) => {
      const data = await read();
      return data.sessions.find(s => s.id === sessionId).rules.program.lifts.find(l => l.variantId === variantId);
    };
    const front = await activeLift('coach-front-squat');
    assert.equal(front.profile, 'athletic', 'front squat keeps its program profile');
    assert.equal(front.trainingMax.both, 255, 'front squat training max restored from program config');
    assert.equal(front.intensity, 0.8, 'front squat intensity restored from program config');
    assert.equal(front.weight.both, 205, 'front squat weight is TM x intensity, rounded to increment');
    assert.equal(front.sets, 4);
    assert.equal(front.reps, 3);

    const rdl = await activeLift('coach-rdl');
    assert.equal(rdl.profile, 'accessory', 'RDL keeps its program profile');
    assert.equal(rdl.weight.both, 235, 'RDL uses exact-variant working history, not warmup/machine/starting weight');
    assert.equal(rdl.sets, 3);
    assert.equal(rdl.reps, 5);

    const fresh = await activeLift('coach-new-lift');
    assert.equal(fresh.profile, 'controlled');
    assert.deepEqual(fresh.weight, {}, 'genuinely new lift remains blank');
    assert.deepEqual(fresh.trainingMax, {}, 'genuinely new lift has no invented training max');
    assert.equal(fresh.intensity, null);

    const unchanged = await activeLift('coach-unchanged');
    assert.equal(unchanged.weight.both, 75, 'unchanged lift keeps its frozen load');
    assert.equal(unchanged.repOutTarget, 10, 'unchanged lift keeps its rep-out target');

    ctx = await museContext();
    assert.equal(ctx.activeSession.prescriptions.find(p => p.variantId === 'coach-front-squat').targetRir, 2, 'front squat effort preserved');
    assert.equal(ctx.activeSession.prescriptions.find(p => p.variantId === 'coach-rdl').targetRir, 2, 'RDL effort preserved');

    // A set logged against a Coach-added lift survives a reload/read-back.
    const setId = crypto.randomUUID();
    assert.equal((await post({
      action: 'log', id: setId, sessionId, variantId: 'coach-rdl',
      weight: 235, reps: 5, rir: 2, side: 'both', type: 'working',
      painLocation: '', painSeverity: 0, note: '',
    })).status, 200);
    let data = await read();
    assert.ok(data.sets.some(s => s.id === setId && s.weight === 235), 'logged Coach-added set survives reload');
    assert.equal((await activeLift('coach-rdl')).weight.both, 235);

    // A second Coach edit must not recompute or clear frozen loads.
    ctx = await museContext();
    assert.equal((await apply({
      requestId: crypto.randomUUID(), sessionId,
      expectedConfiguration: ctx.activeSession.configurationVersion,
      reason: 'Reapply same lineup',
      workout: {name: 'Lower B', exercises},
    })).status, 200);
    assert.equal((await activeLift('coach-unchanged')).weight.both, 75, 'unchanged load remains frozen on reapply');
    assert.equal((await activeLift('coach-front-squat')).weight.both, 205, 'added athletic load remains frozen on reapply');
    assert.equal((await activeLift('coach-rdl')).weight.both, 235, 'added accessory load remains frozen on reapply');
    data = await read();
    assert.ok(data.sets.some(s => s.id === setId), 'logged set survives second Coach edit');
  } finally { h.close(); }
});
