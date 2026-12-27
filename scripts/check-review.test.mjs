import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewed } from './check-review.mjs';

const review = (state, commit_id = 'abc', user = { login: 'review-bot[bot]', type: 'Bot' }) => ({
    state,
    commit_id,
    user
});

test('accepts an approved bot review on the current head', () => {
    assert.ok(reviewed([review('APPROVED')], 'abc', 'momijineko'));
});

test('accepts an approved review from the PR author on the current head', () => {
    assert.ok(reviewed([review('APPROVED', 'abc', { login: 'momijineko', type: 'User' })], 'abc', 'momijineko'));
});

test('rejects reviews that are not approvals, are stale, or are by another human', () => {
    assert.ok(!reviewed([review('CHANGES_REQUESTED')], 'abc', 'momijineko'));
    assert.ok(!reviewed([review('COMMENTED')], 'abc', 'momijineko'));
    assert.ok(!reviewed([review('APPROVED', 'old-sha')], 'abc', 'momijineko'));
    assert.ok(!reviewed([review('APPROVED', 'abc', { login: 'someone-else', type: 'User' })], 'abc', 'momijineko'));
    assert.ok(!reviewed([review('APPROVED')], '', 'momijineko'));
    assert.ok(!reviewed([review('APPROVED')], 'abc', undefined));
});
