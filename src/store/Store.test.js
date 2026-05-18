const test = require('node:test');
const assert = require('node:assert');
const Store = require('./Store');

async function freshStore() {
    const s = new Store(':memory:');
    await s.init();
    return s;
}

test('init creates expected tables', async () => {
    const s = await freshStore();
    const rows = await s._all(
        "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
    );
    const names = rows.map(r => r.name).filter(n => !n.startsWith('sqlite_'));
    assert.deepStrictEqual(names.sort(), ['last_seen_blocks', 'onchain_proposals']);
    await s.close();
});

test('upsertOnchainProposal inserts then updates on conflict', async () => {
    const s = await freshStore();
    await s.upsertOnchainProposal({
        chain: 'ethereum',
        governor: '0xAAA',
        proposal_id: '123',
        description: 'first',
        proposer: '0xBBB',
        vote_start: 1000,
        vote_end: 2000,
        last_known_state: 0
    });
    let row = await s.getOnchainProposal('ethereum', '0xAAA', '123');
    assert.strictEqual(row.description, 'first');
    assert.strictEqual(row.last_known_state, 0);

    await s.upsertOnchainProposal({
        chain: 'ethereum',
        governor: '0xAAA',
        proposal_id: '123',
        description: 'updated',
        proposer: '0xBBB',
        vote_start: 1000,
        vote_end: 2000,
        last_known_state: 1
    });
    row = await s.getOnchainProposal('ethereum', '0xAAA', '123');
    assert.strictEqual(row.description, 'updated');
    assert.strictEqual(row.last_known_state, 1);
    await s.close();
});

test('markAlertSent is idempotent (atomic)', async () => {
    const s = await freshStore();
    await s.upsertOnchainProposal({
        chain: 'ethereum', governor: '0xAAA', proposal_id: '1',
        description: '', proposer: '', vote_start: 0, vote_end: 0, last_known_state: 0
    });

    const first  = await s.markAlertSent('ethereum', '0xAAA', '1', 'new');
    const second = await s.markAlertSent('ethereum', '0xAAA', '1', 'new');
    const third  = await s.markAlertSent('ethereum', '0xAAA', '1', 'started');

    assert.strictEqual(first, true,  'first call must return true');
    assert.strictEqual(second, false, 'second call must return false (already present)');
    assert.strictEqual(third, true,  'different alert id returns true');

    const row = await s.getOnchainProposal('ethereum', '0xAAA', '1');
    assert.deepStrictEqual(JSON.parse(row.alerts_sent).sort(), ['new', 'started']);
    await s.close();
});

test('updateOnchainState updates last_known_state and updated_at', async () => {
    const s = await freshStore();
    await s.upsertOnchainProposal({
        chain: 'base', governor: '0xCCC', proposal_id: '7',
        description: '', proposer: '', vote_start: 0, vote_end: 0, last_known_state: 1
    });
    await s.updateOnchainState('base', '0xCCC', '7', 4);
    const row = await s.getOnchainProposal('base', '0xCCC', '7');
    assert.strictEqual(row.last_known_state, 4);
    await s.close();
});

test('last_seen_blocks set/get round-trip', async () => {
    const s = await freshStore();
    assert.strictEqual(await s.getLastSeenBlock('ethereum', '0xAAA'), null);
    await s.setLastSeenBlock('ethereum', '0xAAA', 12345);
    assert.strictEqual(await s.getLastSeenBlock('ethereum', '0xAAA'), 12345);
    await s.setLastSeenBlock('ethereum', '0xAAA', 12400);
    assert.strictEqual(await s.getLastSeenBlock('ethereum', '0xAAA'), 12400);
    await s.close();
});

test('prune deletes ended proposals older than retentionDays', async () => {
    const s = await freshStore();
    const now = Math.floor(Date.now() / 1000);
    const oldTs = now - (100 * 86400);

    await s._run(
        `INSERT INTO onchain_proposals
         (chain, governor, proposal_id, description, proposer, vote_start, vote_end,
          last_known_state, alerts_sent, created_at, updated_at)
         VALUES (?, ?, ?, '', '', 0, 0, 7, '[]', ?, ?)`,
        ['ethereum', '0xAAA', '1', oldTs, oldTs]
    );
    await s.upsertOnchainProposal({
        chain: 'ethereum', governor: '0xAAA', proposal_id: '2',
        description: '', proposer: '', vote_start: 0, vote_end: 0, last_known_state: 7
    });
    await s._run(
        `INSERT INTO onchain_proposals
         (chain, governor, proposal_id, description, proposer, vote_start, vote_end,
          last_known_state, alerts_sent, created_at, updated_at)
         VALUES (?, ?, ?, '', '', 0, 0, 1, '[]', ?, ?)`,
        ['ethereum', '0xAAA', '3', oldTs, oldTs]
    );

    const deleted = await s.prune(90);
    assert.strictEqual(deleted, 1, 'exactly one row (the old terminal one) should be deleted');

    const surviving = await s._all('SELECT proposal_id FROM onchain_proposals ORDER BY proposal_id');
    assert.deepStrictEqual(surviving.map(r => r.proposal_id), ['2', '3']);
    await s.close();
});
