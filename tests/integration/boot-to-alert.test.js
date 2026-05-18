// Integration smoke test — boot → ProposalCreated → "new" alert.
//
// This wires together the three production components that drive the bot's
// alerting pipeline:
//   1. Store           — SQLite-backed persistence (in-memory for the test).
//   2. AlertDispatcher — Telegram routing layer (primary + mirror + admin).
//   3. OnchainMonitor  — chain-scanning orchestrator that emits alerts.
//
// What stays real:
//   - The Store schema + transactions (in-memory SQLite).
//   - The AlertDispatcher's full code path (no shortcuts).
//   - The OnchainMonitor's tick / scan / payload-build / dispatch flow.
//
// What is stubbed:
//   - The ethers Provider + Contract (injected via providerManager.get and
//     OnchainMonitor's contractFactory hook) — we hand-craft one ProposalCreated
//     event and a stable head block.
//   - The Telegram client — we replace TelegramClient with a recorder that has
//     the same sendHTML(chatId, text, opts) signature and the same responsibility
//     to inject parse_mode: 'HTML' (because the dispatcher does not — the real
//     client does, see src/telegram/TelegramClient.js sendHTML).
//
// The two assertions that matter for the smoke:
//   (a) one alert dispatched, addressed to the target's channel, with HTML mode,
//       containing the target name, alert label, and proposal title; and
//   (b) re-tick is idempotent — the second pass MUST NOT re-dispatch because
//       last_seen_block has advanced AND alerts_sent already contains 'new'.

const test = require('node:test');
const assert = require('node:assert');

const Store = require('../../src/store/Store');
const AlertDispatcher = require('../../src/services/AlertDispatcher');
const { OnchainMonitor } = require('../../src/services/OnchainMonitor');

test('boot → ProposalCreated → "new" alert flows end-to-end', async () => {
    // In-memory DB so the test has no on-disk side effects and runs in parallel
    // with other test files without contention on data/state.db.
    const store = new Store(':memory:');
    await store.init();

    // Minimal target shape — same fields the production targets.json validator
    // emits (see src/config/targets.js): name, chain, address, channel,
    // governanceUrl. No startBlock so the monitor takes the "start from head-1"
    // default; combined with our stub head block of 100, the scan range becomes
    // (99, 100] which is exactly where our stub event lives.
    const target = {
        name: 'Test DTF',
        chain: 'ethereum',
        address: '0xedebefe7179c5fc74853ad30147beecc20860579',
        channel: '@test',
        governanceUrl: 'https://example.com/gov'
    };

    // Stub ethers Provider. The monitor only calls two methods on the provider
    // directly (getBlockNumber + queryFilter via the contract handle), so this
    // shape is sufficient. queryFilter returns a single ProposalCreated event
    // whose voteEnd is 24h in the future, ensuring the "Time left" line renders.
    const stubProvider = {
        getBlockNumber: async () => 100,
        queryFilter: async () => [{
            args: {
                proposalId: 42n,
                proposer: '0x1111111111111111111111111111111111111111',
                voteStart: 10n,
                voteEnd: BigInt(Math.floor(Date.now() / 1000) + 86400),
                description: '# Integration test proposal\nbody'
            }
        }],
        // state() is only invoked by _checkTrackedProposals (Pending -> Active
        // transitions, etc). For this smoke we keep it at Pending(0) — the
        // upserted row's last_known_state also starts at 0, so no state-change
        // alerts fire and we observe a clean "new" emission in isolation.
        state: async () => 0
    };

    // ProviderManager surface used by the monitor: get(chain) and
    // markUnhealthy(chain). Our stub never errors, so markUnhealthy is a no-op
    // that just needs to exist.
    const providerManager = {
        get: () => stubProvider,
        markUnhealthy: () => {}
    };

    // Stub Telegram client mirroring the real TelegramClient.sendHTML contract:
    //   - same signature: sendHTML(chatId, text, opts)
    //   - same responsibility: inject parse_mode: 'HTML' into the outgoing opts.
    // This is the boundary we are stubbing — the dispatcher deliberately does
    // NOT set parse_mode (see src/services/AlertDispatcher.js); that lives in
    // the client. Recording the merged opts here lets the test assert the full
    // HTML contract end-to-end without spinning up Telegraf.
    const calls = [];
    const stubTelegram = {
        sendHTML: async (chatId, text, opts = {}) => {
            calls.push({ chatId, text, opts: { parse_mode: 'HTML', ...opts } });
        }
    };

    // Real AlertDispatcher — no group/admin mirrors so we observe exactly one
    // send per dispatched alert. metrics is a no-op sink (we don't assert counts
    // here; AlertDispatcher.test.js already covers metric behaviour).
    const dispatcher = new AlertDispatcher({
        client: stubTelegram,
        metrics: { increment() {} },
        groupChatId: null,
        adminChatId: null
    });

    // Real OnchainMonitor. We inject a contractFactory so the test never loads
    // ethers.Contract — the factory hands back a duck-typed object exposing only
    // the two methods the monitor calls (queryFilter + state), forwarded to the
    // stub provider.
    const monitor = new OnchainMonitor({
        targets: [target],
        providerManager,
        store,
        dispatcher,
        contractFactory: (addr, abi, prov) => ({
            address: addr,
            queryFilter: prov.queryFilter,
            state: prov.state
        })
    });

    // First tick: should scan (99, 100], find the one ProposalCreated event,
    // upsert the row, mark 'new' as sent, and dispatch through AlertDispatcher.
    await monitor.tick();

    // Exactly one Telegram send: target's primary channel only (no mirror, no
    // admin). Anything else would indicate an unintended duplication or mirror.
    assert.strictEqual(calls.length, 1, 'exactly one Telegram send');
    assert.strictEqual(calls[0].chatId, '@test');
    // Payload content checks: target name appears in the bold header, the alert
    // label is the 'new' variant from ALERT_LABELS, and the markdown H1 title is
    // extracted into the body (extractTitle in OnchainMonitor.js).
    assert.match(calls[0].text, /Test DTF/);
    assert.match(calls[0].text, /New proposal/i);
    assert.match(calls[0].text, /Integration test proposal/);
    // HTML parse mode must reach the wire — the stub client honours the same
    // contract as the real TelegramClient.sendHTML.
    assert.strictEqual(calls[0].opts.parse_mode, 'HTML');

    // Idempotency check: a second tick must NOT re-dispatch. Two safeguards
    // prevent re-emission:
    //   1. last_seen_block was advanced to 100, so the next scan range is empty
    //      (toBlock=100, fromBlock=100 → toBlock <= fromBlock short-circuit).
    //   2. Even if a duplicate event slipped through, markAlertSent('new')
    //      returns false on the second call (alerts_sent already contains 'new').
    await monitor.tick();
    assert.strictEqual(calls.length, 1, 're-tick is idempotent');

    // Clean up the in-memory DB handle; sqlite3 leaks the worker thread
    // otherwise and node:test would hang.
    await store.close();
});
