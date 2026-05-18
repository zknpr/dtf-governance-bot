const path = require('node:path');
const cron = require('node-cron');

const config = require('./config/config');
const { loadTargets } = require('./config/targets');
const Store = require('./store/Store');
const ProviderManager = require('./services/ProviderManager');
const TelegramClient = require('./telegram/TelegramClient');
const AlertDispatcher = require('./services/AlertDispatcher');
const { OnchainMonitor } = require('./services/OnchainMonitor');
const metrics = require('./utils/metrics');

const log = (...args) => console.log(new Date().toISOString(), ...args);

async function main() {
    if (!config.botToken) {
        console.error('FATAL: BOT_TOKEN is required in .env');
        process.exit(1);
    }

    // 2. Targets
    const targetsPath = path.resolve(process.cwd(), 'targets.json');
    let targets;
    try { targets = loadTargets(targetsPath); }
    catch (err) {
        console.error('FATAL: failed to load targets.json:', err.message);
        process.exit(1);
    }
    log(`Loaded ${targets.length} target(s) from ${targetsPath}`);

    // 3. Store
    const store = new Store(config.dbPath);
    await store.init();
    log(`Store ready at ${config.dbPath}`);

    // 4. Per-chain providers (only for chains referenced)
    const chainsUsed = new Set(targets.map(t => t.chain));
    const rpcSubset = {};
    for (const c of chainsUsed) {
        if (!config.rpc[c]) {
            console.error(`FATAL: no RPC config for chain ${c}`);
            process.exit(1);
        }
        rpcSubset[c] = config.rpc[c];
    }
    const providerManager = new ProviderManager(rpcSubset);

    // 5. Telegram + dispatcher
    const startTime = Date.now();
    const telegram = new TelegramClient({
        botToken: config.botToken,
        getStatus: () => ({
            proposals: '(see /monitor)',
            alertsSent: metrics.counters && metrics.counters.alertsSent,
            alertFailures: metrics.counters && metrics.counters.alertFailures,
            uptime: `${Math.floor((Date.now() - startTime) / 1000)}s`
        })
    });
    const dispatcher = new AlertDispatcher({
        client: telegram,
        metrics,
        groupChatId: config.groupChatId,
        adminChatId: config.adminChatId
    });

    // 6. Monitor
    const monitor = new OnchainMonitor({
        targets,
        providerManager,
        store,
        dispatcher,
        metrics
    });

    // 7. Cron — main tick + hourly prune
    const tickTask = cron.schedule(config.pollInterval, async () => {
        try { await monitor.tick(); }
        catch (err) { console.error('tick error:', err); }
    });
    const pruneTask = cron.schedule(config.pruneInterval, async () => {
        try {
            const n = await store.prune(config.retentionDays);
            if (n > 0) log(`pruned ${n} ended proposals`);
        } catch (err) { console.error('prune error:', err); }
    });

    // 8. Telegram launch + first tick
    await telegram.start();
    log('Telegram client started');
    await monitor.tick().catch(err => console.error('initial tick error:', err));
    log('Initial tick complete; entering schedule');

    // 9. Graceful shutdown
    let shuttingDown = false;
    const shutdown = async (sig) => {
        if (shuttingDown) return;
        shuttingDown = true;
        log(`Received ${sig}, shutting down…`);
        tickTask.stop();
        pruneTask.stop();
        telegram.stop();
        try { await store.close(); } catch { /* noop */ }
        log('Bye.');
        process.exit(0);
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch(err => {
    console.error('FATAL:', err);
    process.exit(1);
});
