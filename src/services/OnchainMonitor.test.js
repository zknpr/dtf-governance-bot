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
