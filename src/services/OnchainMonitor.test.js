const test = require('node:test');
const assert = require('node:assert');
const {
    GOVERNOR_ABI,
    isRetryableError,
    extractTitle,
    buildPayload,
    ENDING_ALERTS
} = require('./OnchainMonitor');

test('GOVERNOR_ABI contains ProposalCreated and state()', () => {
    const text = GOVERNOR_ABI.join('\n');
    assert.match(text, /event ProposalCreated/);
    assert.match(text, /function state\(uint256 proposalId\)/);
});

test('isRetryableError matches known transient patterns', () => {
    assert.strictEqual(isRetryableError({ code: 'TIMEOUT', message: '' }), true);
    assert.strictEqual(isRetryableError({ code: 'SERVER_ERROR', message: '' }), true);
    assert.strictEqual(isRetryableError({ message: '502 bad gateway' }), true);
    assert.strictEqual(isRetryableError({ message: 'ECONNRESET' }), true);
    assert.strictEqual(isRetryableError({ message: 'unrelated error' }), false);
});

test('extractTitle pulls a markdown H1 from description', () => {
    assert.strictEqual(extractTitle('# My Proposal\n\nbody'), 'My Proposal');
    assert.strictEqual(extractTitle('No header here'), 'No header here'.slice(0, 80));
});

test('buildPayload produces escaped HTML with the target name + alert label', () => {
    const p = buildPayload({
        alert: 'new',
        target: { name: 'Open Index', governanceUrl: 'https://example.com' },
        proposal: { proposal_id: '42', title: 'A & B', proposer: '0xabc', vote_end: 99999999999, description: 'Body' }
    });
    assert.match(p, /Open Index/);
    assert.match(p, /A &amp; B/);
    assert.match(p, /new proposal/i);
});

test('ENDING_ALERTS has 1d and 1h thresholds', () => {
    const ids = ENDING_ALERTS.map(a => a.id);
    assert.deepStrictEqual(ids, ['1d', '1h']);
});
