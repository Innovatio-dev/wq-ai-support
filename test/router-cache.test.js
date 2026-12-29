// Support router calls share one OpenRouter session, so its large static prompt is cached across conversations.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.MOCK_OPENAI = '0';
process.env.OPENROUTER_API_KEY = 'test-key';
const requests = [];
// No network: every call gets a flagged route, so the turn ends after the router.
globalThis.fetch = async (_url, init) => {
  requests.push(JSON.parse(init.body));
  const route = { intent: 'answer', paths: [], search_terms: '', reply_language: 'English', flagged: true };
  return Response.json({
    id: 'r', object: 'response', status: 'completed', usage: { input_tokens: 1, output_tokens: 1, cost: 0 },
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(route), annotations: [] }] }],
  });
};
const { runSupportTurn } = await import('../src/agents/support.js');
const { resolveCombo } = await import('../src/config.js');

test('support router: same session, model and instructions for different conversations', async () => {
  for (const id of ['conv-a', 'conv-b']) {
    await runSupportTurn({ text: 'hello', conv: { id, turns: [] }, combo: resolveCombo('support'), safetyId: id, sse: { closed: false, send() {} } });
  }
  const [a, b] = requests;
  assert.equal(requests.length, 2);
  assert.equal(a.model, 'openai/gpt-6-luna');
  assert.ok(a.session_id);
  assert.equal(a.session_id, b.session_id);
  assert.equal(a.instructions, b.instructions);
  assert.notEqual(a.safety_identifier, b.safety_identifier, 'users stay distinguishable');
});
