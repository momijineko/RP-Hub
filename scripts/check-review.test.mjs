import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewed } from './check-review.mjs';

test('only completed Codex reviews with no open findings on the current head pass', () => {
    const code = { commit_sha: 'abc', status: 'completed', has_unresolved_findings: false };
    const comment = (code_review, security_review) => ({
        user: { id: 199175422, type: 'Bot' },
        body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify({ code_review, security_review })} -->`
    });
    assert.ok(reviewed([comment(code, { status: null })], 'abc'));
    assert.ok(!reviewed([], 'abc'));
    assert.ok(!reviewed([{ ...comment(code), user: { id: 1, type: 'Bot' } }], 'abc'));
    assert.ok(!reviewed([comment(code)], 'new'));
    assert.ok(!reviewed([comment({ ...code, has_unresolved_findings: true })], 'abc'));
    const pending = { ...code, status: 'pending' };
    assert.ok(!reviewed([comment(code), comment(pending)], 'abc'));
    assert.ok(!reviewed([comment(code, pending)], 'abc'));
});
