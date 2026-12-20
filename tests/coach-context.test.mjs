import test from 'node:test';
import assert from 'node:assert/strict';
import {accountHarness} from './account-harness.mjs';

// Regression (Dec 20, 2026): Coach treated every request in isolation. James
// told Coach he had no barbell, then a later request in the same workout
// added barbell Romanian deadlift back. A constraint stated to Coach must
// survive for the rest of that session, including when the proposal that
// carried it was never applied.
test('e2e: Coach remembers prior requests in the same session only', async () => {
  const h = await accountHarness();
  const originalFetch = globalThis.fetch;
  const payloads = [];
  try {
    const cookie = (await h.login(h.loginKey)).headers.get('set-cookie').split(';')[0];
    const read = async () => (await h.call('/api/workout', cookie)).json();
    const post = (a) => h.call('/api/workout', cookie, a);
    const coach = (a, c = cookie) => h.call('/api/coach', c, a);
    const propose = (message, c = cookie) => coach({action: 'propose', requestId: crypto.randomUUID(), message}, c);

    let state = await read();
    const ownerId = state.account.id;
    const variant = state.variants[0];
    const sessionA = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sessionA, name: 'Session A', plan: [variant.id]})).status, 200);

    globalThis.__accountEnv.OPENROUTER_API_KEY = 'test-key-not-real';
    globalThis.fetch = async (url, options) => {
      assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
      const payload = JSON.parse(options.body);
      payloads.push(payload);
      const request = JSON.parse(payload.messages.at(-1).content).request;
      if (request.includes('left knee')) return new Response('provider failure', {status: 500});
      let answer = {reply: 'Understood. I will keep the current constraints in force.', operation: null};
      if (request.includes("don't have a barbell")) {
        answer = {
          reply: 'I will use a dumbbell Romanian deadlift instead of a barbell Romanian deadlift.',
          operation: {type: 'adjust_workout', workout: {name: 'Session A', exercises: [
            {variantId: variant.id, sets: 2, minReps: 5, maxReps: 5, targetRir: 2},
          ]}},
        };
      }
      return Response.json({choices: [{message: {content: JSON.stringify(answer)}}]});
    };
    const lastPayload = () => payloads.at(-1);
    const lastUser = () => JSON.parse(lastPayload().messages.at(-1).content);
    const priorEntries = () => lastUser().priorCoachConversationForThisSession?.entries ?? [];

    // Even a failed provider request was something James told Coach today;
    // the constraint must be persisted for the next request in this session.
    assert.equal((await propose('My left knee hurts today; avoid painful knee work.')).status, 502);

    const barbellMessage = "I don't have a barbell today; use dumbbells only.";
    const firstResponse = await propose(barbellMessage);
    assert.equal(firstResponse.status, 200);
    const firstProposal = (await firstResponse.json()).proposal;

    // Do not apply the first proposal yet. The next prompt must still carry
    // both earlier requests, chronologically, with proposed/failed status.
    assert.equal((await propose('Make the rest of this workout shorter.')).status, 200);
    let entries = priorEntries();
    assert.deepEqual(entries.map(e => e.userMessage), [
      'My left knee hurts today; avoid painful knee work.',
      barbellMessage,
    ], 'second prompt contains earlier same-session Coach requests in chronological order');
    assert.equal(entries[0].status, 'failed');
    assert.equal(entries[1].status, 'proposed', 'unapplied proposal is labelled proposed, not applied');
    assert.match(entries[1].coachResponse, /dumbbell Romanian deadlift/);
    assert.match(entries[1].proposalSummary, /adjust_workout/);
    assert.ok(entries[1].proposalSummary.includes(variant.id));
    const systemText = lastPayload().messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
    assert.match(systemText, /remain in force/i);
    assert.match(systemText, /Do not reintroduce/i);
    assert.match(systemText, /explicitly overrides/i);
    assert.match(systemText, /conflict/i);

    let row = h.sql.prepare('SELECT * FROM coach_requests WHERE owner = ? AND id = ?').get(ownerId, firstProposal.id);
    assert.equal(row.session_id, sessionA, 'Coach request is linked to the active session');
    assert.equal(row.status, 'proposed');
    assert.match(row.response_summary, /dumbbell Romanian deadlift/);

    // Applying links the change back to the originating request, and the
    // next prompt sees it as applied with an operation summary.
    assert.equal((await coach({action: 'apply', requestId: firstProposal.id})).status, 200);
    row = h.sql.prepare('SELECT * FROM coach_requests WHERE owner = ? AND id = ?').get(ownerId, firstProposal.id);
    assert.equal(row.status, 'applied');
    assert.equal(typeof row.applied_at, 'number');
    assert.match(row.applied_summary, /adjust_workout/);
    assert.ok(row.applied_summary.includes(variant.id));
    assert.ok(h.sql.prepare('SELECT * FROM coach_messages WHERE owner = ? AND id = ?').get(ownerId, `${ownerId}:apply:${firstProposal.id}`),
      'applied workout change is recorded in coach_messages');

    assert.equal((await propose('Add a hinge movement if it fits.')).status, 200);
    entries = priorEntries();
    assert.deepEqual(entries.map(e => e.userMessage), [
      'My left knee hurts today; avoid painful knee work.',
      barbellMessage,
      'Make the rest of this workout shorter.',
    ]);
    assert.equal(entries[1].status, 'applied');
    assert.match(entries[1].appliedSummary, /adjust_workout/);
    assert.equal(entries.filter(e => e.userMessage === barbellMessage).length, 1,
      'applied Coach request is not duplicated from coach_messages');

    // Direct applied Coach instructions for the same session are context too.
    assert.equal((await post({
      action: 'coach', id: crypto.randomUUID(), sessionId: sessionA,
      variantId: variant.id, message: 'No cable machine today either.',
    })).status, 200);
    // Requests made before session_id existed are backfilled from proposal
    // JSON, so an active workout already under way at deploy keeps context.
    const legacyId = crypto.randomUUID();
    const legacyMessage = 'Legacy constraint: no Smith machine today.';
    h.sql.prepare(`INSERT INTO coach_requests (owner,id,created_at,message,status,proposal)
      VALUES (?,?,?,?,?,?)`).run(ownerId, legacyId, Date.now() + 1000, legacyMessage, 'proposed',
      JSON.stringify({id: legacyId, status: 'proposed', message: legacyMessage, sessionId: sessionA,
        reply: 'Legacy reply: no Smith machine.', operation: null, expectedConfiguration: null, expectedRevision: 0}));
    assert.equal((await h.call('/api/coach', cookie)).status, 200);
    row = h.sql.prepare('SELECT * FROM coach_requests WHERE owner = ? AND id = ?').get(ownerId, legacyId);
    assert.equal(row.session_id, sessionA, 'legacy Coach request is backfilled to its session');
    assert.match(row.response_summary, /no Smith machine/);

    assert.equal((await propose('What can I do next?')).status, 200);
    entries = priorEntries();
    assert.ok(entries.some(e => e.userMessage === 'No cable machine today either.' && e.status === 'applied'),
      'direct same-session Coach instruction is included as applied context');
    assert.ok(entries.some(e => e.userMessage === legacyMessage && e.status === 'proposed'),
      'backfilled legacy same-session Coach request is included');

    // A different session for the same owner gets none of Session A's context.
    assert.equal((await post({action: 'finish', sessionId: sessionA})).status, 200);
    const sessionB = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sessionB, name: 'Session B', plan: [variant.id]})).status, 200);
    assert.equal((await propose('Plan this workout.')).status, 200);
    assert.deepEqual(priorEntries(), [], 'different session receives no prior Coach conversation');
    assert.equal(JSON.stringify(lastPayload()).includes(barbellMessage), false,
      'different session prompt does not leak the earlier constraint');
    assert.equal((await post({action: 'finish', sessionId: sessionB})).status, 200);

    // Context is capped to the most recent 12 entries, still chronological.
    const sessionC = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sessionC, name: 'Session C', plan: [variant.id]})).status, 200);
    const insert = h.sql.prepare(`INSERT INTO coach_requests
      (owner,id,created_at,message,status,proposal,session_id,response_summary)
      VALUES (?,?,?,?,?,?,?,?)`);
    for (let i = 0; i < 15; i++) {
      const id = crypto.randomUUID();
      const message = `Cap context ${i} unique`;
      insert.run(ownerId, id, Date.now() - 11 * 60_000 + i * 1000, message, 'proposed',
        JSON.stringify({id, sessionId: sessionC, message, reply: `Cap reply ${i}`, operation: null}),
        sessionC, `Cap reply ${i}`);
    }
    assert.equal((await propose('Use the recent context.')).status, 200);
    entries = priorEntries();
    assert.equal(entries.length, 12, 'Coach conversation context is capped at 12 entries');
    assert.equal(entries[0].userMessage, 'Cap context 3 unique');
    assert.equal(entries.at(-1).userMessage, 'Cap context 14 unique');

    // A different owner gets none of the original owner's Coach context.
    const partnerKey = (await (await h.call('/api/account', cookie, {action: 'create_partner', name: 'Partner'})).json()).key;
    const partner = (await h.login(partnerKey)).headers.get('set-cookie').split(';')[0];
    const partnerState = await (await h.call('/api/workout', partner)).json();
    const partnerSession = crypto.randomUUID();
    assert.equal((await h.call('/api/workout', partner, {
      action: 'start', id: partnerSession, name: 'Partner session', plan: [partnerState.variants[0].id],
    })).status, 200);
    assert.equal((await propose('Plan my workout.', partner)).status, 200);
    assert.deepEqual(priorEntries(), [], 'different owner receives no Coach conversation');
    assert.equal(JSON.stringify(lastPayload()).includes(barbellMessage), false,
      'different owner prompt does not leak the constraint');

    // Discarding a session also removes its failed/proposed Coach requests,
    // including rows that have no proposal JSON to match on.
    assert.equal((await post({action: 'finish', sessionId: sessionC})).status, 200);
    const sessionD = crypto.randomUUID();
    assert.equal((await post({action: 'start', id: sessionD, name: 'Session D', plan: [variant.id]})).status, 200);
    assert.equal((await propose('My left knee hurts today; discard this session.')).status, 502);
    assert.equal(h.sql.prepare('SELECT count(*) n FROM coach_requests WHERE owner = ? AND session_id = ?').get(ownerId, sessionD).n, 1);
    assert.equal((await post({action: 'abort', sessionId: sessionD})).status, 200);
    assert.equal(h.sql.prepare('SELECT count(*) n FROM coach_requests WHERE owner = ? AND session_id = ?').get(ownerId, sessionD).n, 0,
      'abort removes session-linked Coach requests');
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.__accountEnv.OPENROUTER_API_KEY;
    h.close();
  }
});
