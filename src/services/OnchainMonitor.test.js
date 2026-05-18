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

const { OnchainMonitor } = require('./OnchainMonitor');
const Store = require('../store/Store');

function fakeProvider(blockNumber, events) {
    return {
        getBlockNumber: async () => blockNumber,
        queryFilter: async () => events || []
    };
}

function fakeContractFactory(provider) {
    return (address, abi, prov) => ({
        address,
        provider: prov,
        queryFilter: prov.queryFilter,
        state: prov.state || (async () => 0)
    });
}

function fakeDispatcher() {
    const sent = [];
    return {
        sent,
        send: async (target, payload) => { sent.push({ target, payload }); }
    };
}

function fakeProviderManager(provider) {
    return {
        get: () => provider,
        markUnhealthy: () => {}
    };
}

async function freshStore() {
    const s = new Store(':memory:');
    await s.init();
    return s;
}

test('tick: new ProposalCreated event triggers a "new" alert', async () => {
    const store = await freshStore();
    const dispatcher = fakeDispatcher();
    const event = {
        args: {
            proposalId: 42n,
            proposer: '0xAAAA',
            voteStart: 1000n,
            voteEnd: 5000n,
            description: '# Hello world\nbody'
        }
    };
    const provider = fakeProvider(100, [event]);
    const monitor = new OnchainMonitor({
        targets: [{ name: 'OI', chain: 'ethereum', address: '0xGov', channel: '@c' }],
        providerManager: fakeProviderManager(provider),
        store,
        dispatcher,
        contractFactory: fakeContractFactory(provider)
    });

    await monitor.tick();
    assert.strictEqual(dispatcher.sent.length, 1);
    assert.match(dispatcher.sent[0].payload, /OI.*New proposal/);
    const row = await store.getOnchainProposal('ethereum', '0xGov', '42');
    assert.ok(row);
    assert.strictEqual(JSON.parse(row.alerts_sent).includes('new'), true);
    await store.close();
});

test('tick: re-running the same event does NOT re-send the "new" alert', async () => {
    const store = await freshStore();
    const dispatcher = fakeDispatcher();
    const event = {
        args: { proposalId: 1n, proposer: '0xA', voteStart: 0n, voteEnd: 0n, description: 'x' }
    };
    const provider = fakeProvider(100, [event]);
    const monitor = new OnchainMonitor({
        targets: [{ name: 'OI', chain: 'ethereum', address: '0xGov', channel: '@c' }],
        providerManager: fakeProviderManager(provider),
        store, dispatcher,
        contractFactory: fakeContractFactory(provider)
    });
    await monitor.tick();
    await monitor.tick();
    assert.strictEqual(dispatcher.sent.length, 1);
    await store.close();
});

test('tick: setLastSeenBlock advances after each successful tick', async () => {
    const store = await freshStore();
    const dispatcher = fakeDispatcher();
    const provider = fakeProvider(500, []);
    const monitor = new OnchainMonitor({
        targets: [{ name: 'OI', chain: 'ethereum', address: '0xGov', channel: '@c' }],
        providerManager: fakeProviderManager(provider),
        store, dispatcher,
        contractFactory: fakeContractFactory(provider)
    });
    await monitor.tick();
    assert.strictEqual(await store.getLastSeenBlock('ethereum', '0xGov'), 500);
    await store.close();
});

test('tick: one target failing does not break the other (Promise.allSettled)', async () => {
    const store = await freshStore();
    const dispatcher = fakeDispatcher();
    const okProvider = fakeProvider(100, [
        { args: { proposalId: 7n, proposer: '0xX', voteStart: 0n, voteEnd: 0n, description: 'a' } }
    ]);
    const badProvider = {
        getBlockNumber: async () => { throw new Error('boom'); },
        queryFilter: async () => { throw new Error('boom'); }
    };
    const pm = {
        get: (chain) => (chain === 'ethereum' ? okProvider : badProvider),
        markUnhealthy: () => {}
    };
    const monitor = new OnchainMonitor({
        targets: [
            { name: 'A', chain: 'ethereum', address: '0xA', channel: '@c' },
            { name: 'B', chain: 'base',     address: '0xB', channel: '@d' }
        ],
        providerManager: pm,
        store, dispatcher,
        contractFactory: (addr, abi, prov) => ({
            address: addr,
            queryFilter: prov.queryFilter,
            state: async () => 0
        })
    });
    await monitor.tick();
    assert.strictEqual(dispatcher.sent.length, 1, 'A delivered despite B failing');
    assert.strictEqual(dispatcher.sent[0].target.name, 'A');
    await store.close();
});

test('state transition Pending → Active fires "started" alert', async () => {
    const store = await freshStore();
    const dispatcher = fakeDispatcher();
    await store.upsertOnchainProposal({
        chain: 'ethereum', governor: '0xGov', proposal_id: '1',
        description: 'd', proposer: '0xA', vote_start: 0, vote_end: 9999999999, last_known_state: 0
    });
    await store.markAlertSent('ethereum', '0xGov', '1', 'new');

    const provider = fakeProvider(100, []);
    provider.state = async () => 1;

    const monitor = new OnchainMonitor({
        targets: [{ name: 'OI', chain: 'ethereum', address: '0xGov', channel: '@c' }],
        providerManager: fakeProviderManager(provider),
        store, dispatcher,
        contractFactory: (addr, abi, prov) => ({ address: addr, state: prov.state, queryFilter: prov.queryFilter })
    });
    await monitor.tick();

    const startedAlerts = dispatcher.sent.filter(s => /Voting started/.test(s.payload));
    assert.strictEqual(startedAlerts.length, 1);
    const row = await store.getOnchainProposal('ethereum', '0xGov', '1');
    assert.strictEqual(row.last_known_state, 1);
    await store.close();
});

test('ending alert: active proposal with <24h left fires "1d"', async () => {
    const store = await freshStore();
    const dispatcher = fakeDispatcher();
    const now = Math.floor(Date.now() / 1000);
    await store.upsertOnchainProposal({
        chain: 'ethereum', governor: '0xGov', proposal_id: '1',
        description: '', proposer: '', vote_start: 0, vote_end: now + 60000, last_known_state: 1
    });
    await store.markAlertSent('ethereum', '0xGov', '1', 'new');
    await store.markAlertSent('ethereum', '0xGov', '1', 'started');

    const provider = fakeProvider(100, []);
    provider.state = async () => 1;
    const monitor = new OnchainMonitor({
        targets: [{ name: 'OI', chain: 'ethereum', address: '0xGov', channel: '@c' }],
        providerManager: fakeProviderManager(provider),
        store, dispatcher,
        contractFactory: (addr, abi, prov) => ({ address: addr, state: prov.state, queryFilter: prov.queryFilter })
    });
    await monitor.tick();

    const oneDay = dispatcher.sent.filter(s => /1 day/.test(s.payload));
    assert.strictEqual(oneDay.length, 1);
    await store.close();
});

test('terminal state Executed fires "executed" alert exactly once', async () => {
    const store = await freshStore();
    const dispatcher = fakeDispatcher();
    await store.upsertOnchainProposal({
        chain: 'ethereum', governor: '0xGov', proposal_id: '1',
        description: '', proposer: '', vote_start: 0, vote_end: 0, last_known_state: 1
    });
    await store.markAlertSent('ethereum', '0xGov', '1', 'new');
    await store.markAlertSent('ethereum', '0xGov', '1', 'started');

    const provider = fakeProvider(100, []);
    provider.state = async () => 7;
    const monitor = new OnchainMonitor({
        targets: [{ name: 'OI', chain: 'ethereum', address: '0xGov', channel: '@c' }],
        providerManager: fakeProviderManager(provider),
        store, dispatcher,
        contractFactory: (addr, abi, prov) => ({ address: addr, state: prov.state, queryFilter: prov.queryFilter })
    });
    await monitor.tick();
    await monitor.tick();
    const executedAlerts = dispatcher.sent.filter(s => /Proposal executed/.test(s.payload));
    assert.strictEqual(executedAlerts.length, 1);
    await store.close();
});

test('state transition Active → Succeeded fires "succeeded" alert', async () => {
    const store = await freshStore();
    const dispatcher = fakeDispatcher();
    await store.upsertOnchainProposal({
        chain: 'ethereum', governor: '0xGov', proposal_id: '1',
        description: 'd', proposer: '0xA', vote_start: 0, vote_end: 9999999999, last_known_state: 1
    });
    await store.markAlertSent('ethereum', '0xGov', '1', 'new');
    await store.markAlertSent('ethereum', '0xGov', '1', 'started');

    const provider = fakeProvider(100, []);
    provider.state = async () => 4; // Succeeded

    const monitor = new OnchainMonitor({
        targets: [{ name: 'OI', chain: 'ethereum', address: '0xGov', channel: '@c' }],
        providerManager: fakeProviderManager(provider),
        store, dispatcher,
        contractFactory: (addr, abi, prov) => ({ address: addr, state: prov.state, queryFilter: prov.queryFilter })
    });
    await monitor.tick();

    const succeededAlerts = dispatcher.sent.filter(s => /Proposal succeeded/.test(s.payload));
    assert.strictEqual(succeededAlerts.length, 1, 'should fire succeeded alert');
    const row = await store.getOnchainProposal('ethereum', '0xGov', '1');
    assert.strictEqual(row.last_known_state, 4);
    await store.close();
});

test('state transition Succeeded → Queued fires "queued" alert', async () => {
    const store = await freshStore();
    const dispatcher = fakeDispatcher();
    await store.upsertOnchainProposal({
        chain: 'ethereum', governor: '0xGov', proposal_id: '1',
        description: 'd', proposer: '0xA', vote_start: 0, vote_end: 0, last_known_state: 4
    });
    await store.markAlertSent('ethereum', '0xGov', '1', 'new');
    await store.markAlertSent('ethereum', '0xGov', '1', 'started');
    await store.markAlertSent('ethereum', '0xGov', '1', 'succeeded');

    const provider = fakeProvider(100, []);
    provider.state = async () => 5; // Queued

    const monitor = new OnchainMonitor({
        targets: [{ name: 'OI', chain: 'ethereum', address: '0xGov', channel: '@c' }],
        providerManager: fakeProviderManager(provider),
        store, dispatcher,
        contractFactory: (addr, abi, prov) => ({ address: addr, state: prov.state, queryFilter: prov.queryFilter })
    });
    await monitor.tick();

    const queuedAlerts = dispatcher.sent.filter(s => /Proposal queued/.test(s.payload));
    assert.strictEqual(queuedAlerts.length, 1, 'should fire queued alert');
    await store.close();
});
