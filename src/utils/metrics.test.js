const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const metrics = require('./metrics');

beforeEach(() => {
    metrics.reset();
});

test('Metrics: inc', async (t) => {
    // Default increment
    metrics.inc('cacheHits');
    assert.strictEqual(metrics.get('cacheHits'), 1);

    // Specific amount
    metrics.inc('cacheHits', 5);
    assert.strictEqual(metrics.get('cacheHits'), 6);

    // Unknown metric
    const warnMock = t.mock.method(console, 'warn', () => {});
    metrics.inc('unknownMetric');
    assert.strictEqual(warnMock.mock.callCount(), 1);
    const args = warnMock.mock.calls[0].arguments;
    assert.ok(args[0].includes('Unknown metric'));
});

test('Metrics: increment alias delegates to inc', async (t) => {
    // increment() is the public name used by AlertDispatcher/OnchainMonitor/index.js.
    // Ensure it actually exists and updates the same counters as inc().
    assert.strictEqual(typeof metrics.increment, 'function');

    metrics.increment('alertFailures');
    metrics.increment('alertFailures', 3);
    assert.strictEqual(metrics.get('alertFailures'), 4);
    assert.strictEqual(metrics.counters.alertFailures, 4);

    // Unknown metric should warn through the same path as inc().
    const warnMock = t.mock.method(console, 'warn', () => {});
    metrics.increment('nonExistentCounter');
    assert.strictEqual(warnMock.mock.callCount(), 1);
    assert.ok(warnMock.mock.calls[0].arguments[0].includes('Unknown metric'));
});

test('Metrics: get', () => {
    metrics.inc('cacheMisses', 10);
    assert.strictEqual(metrics.get('cacheMisses'), 10);
    assert.strictEqual(metrics.get('nonExistent'), 0);
});

test('Metrics: getCacheHitRate', () => {
    // N/A case
    assert.strictEqual(metrics.getCacheHitRate(), 'N/A');

    // Hits and Misses
    metrics.inc('cacheHits', 80);
    metrics.inc('cacheMisses', 20);
    // 80 / 100 = 80.0%
    assert.strictEqual(metrics.getCacheHitRate(), '80.0%');
});

test('Metrics: getUptime', async (t) => {
    const startTime = 1000000;
    t.mock.method(Date, 'now', () => startTime);
    metrics.reset(); // Sets startTime to 1000000

    // < 1 minute
    t.mock.method(Date, 'now', () => startTime + 30000); // +30s
    assert.strictEqual(metrics.getUptime(), '&lt; 1m');

    // > 1 day, 2 hours, 3 minutes
    // 1 day = 86400s
    // 2 hours = 7200s
    // 3 minutes = 180s
    // Total = 93780s -> 93780000ms
    t.mock.method(Date, 'now', () => startTime + 93780000);
    assert.strictEqual(metrics.getUptime(), '1d 2h 3m');
});

test('Metrics: toTelegramString', async (t) => {
    const startTime = 1000000;
    t.mock.method(Date, 'now', () => startTime);
    metrics.reset();

    metrics.inc('alertsSent', 5);
    metrics.inc('alertFailures', 1);

    // Move time forward 1 hour
    t.mock.method(Date, 'now', () => startTime + 3600000);

    const str = metrics.toTelegramString();

    assert.ok(str.includes('📊 <b>Bot Metrics</b>'));
    assert.ok(str.includes('<b>Uptime:</b> 1h'));
    assert.ok(str.includes('<b>Alerts:</b> 5 sent, 1 failed'));
});

test('Metrics: reset', async (t) => {
    metrics.inc('dbWrites', 50);

    // Verify counters are reset
    metrics.reset();
    assert.strictEqual(metrics.get('dbWrites'), 0);

    // Verify startTime update
    const T1 = 2000000;
    t.mock.method(Date, 'now', () => T1);
    metrics.reset(); // startTime = T1

    // Mock time T2 = T1 + 65s
    const T2 = T1 + 65000;
    t.mock.method(Date, 'now', () => T2);

    assert.strictEqual(metrics.getUptime(), '1m');
});
