// Bonus, rank and commission articles reach the answer model for signed-in members only, never for guests.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.MOCK_OPENAI = '0';
process.env.OPENROUTER_API_KEY = 'test-key';
let picked = [];
let answerRequest = null;
// No network: the router picks `picked`; the answer call is recorded and refused, which ends the turn.
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body);
  if (body.stream) {
    answerRequest = body;
    return Response.json({ error: { message: 'stop here' } }, { status: 400 });
  }
  const route = { intent: 'answer', paths: picked, search_terms: '', reply_language: 'English', flagged: false };
  return Response.json({
    id: 'r', object: 'response', status: 'completed', usage: { input_tokens: 1, output_tokens: 1, cost: 0 },
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(route), annotations: [] }] }],
  });
};
const { runSupportTurn } = await import('../src/agents/support.js');
const { resolveCombo } = await import('../src/config.js');
const { loadKnowledgeBases } = await import('../src/kb.js');
const kb = loadKnowledgeBases().support;

async function articlesFor(user, paths) {
  picked = paths;
  answerRequest = null;
  await assert.rejects(runSupportTurn({ text: 'q', conv: { id: 'c', turns: [] }, combo: resolveCombo('support'), safetyId: 's', user, sse: { closed: false, send() {} } }));
  const developer = answerRequest.input.find((m) => m.role === 'developer').content;
  return { developer, paths: [...developer.matchAll(/<article path="([^"]+)">/g)].map((m) => m[1]) };
}

const FAST5 = 'in-app-features/how-the-fast-5-bonus-works';
const GUIDE = 'membership/compensation-plan-guide';
const LOGIN = 'account/logging-in/how-to-log-in-and-reset-your-password';

test('a guest never gets a bonus article; the Plan guide takes its place', async () => {
  const guest = await articlesFor(null, [FAST5, LOGIN]);
  assert.deepEqual(guest.paths, [LOGIN, GUIDE]);
  assert.match(guest.developer, /GUEST/);
  assert.doesNotMatch(guest.developer, /\$500/);
});

test('a signed-in member gets the bonus article', async () => {
  const member = await articlesFor({ name: 'Ana' }, [FAST5, GUIDE]);
  assert.deepEqual(member.paths, [FAST5, GUIDE]);
  assert.match(member.developer, /\$500/);
});

test('other articles are the same for guests', async () => {
  assert.deepEqual((await articlesFor(null, [LOGIN])).paths, [LOGIN]);
});

test('every article about bonuses, ranks and commissions is for members only', () => {
  const rules = kb.paths.filter((p) => /bonus|rank|sitb|commission|refer-4-codes$|generational|clawback|key-rules/.test(p));
  assert.equal(rules.length, 13);
  for (const p of rules) assert.equal(kb.get(p).meta.audience, 'members', p);
});
