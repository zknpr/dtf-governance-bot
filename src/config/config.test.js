const test = require('node:test');
const assert = require('node:assert');

test('config exposes the expected shape', () => {
    process.env.BOT_TOKEN = 'test-token';
    delete require.cache[require.resolve('./config')];
    const config = require('./config');

    assert.strictEqual(config.botToken, 'test-token');
    assert.strictEqual(typeof config.pollInterval, 'string');
    assert.ok(Array.isArray(config.rpc.ethereum.fallbacks));
    assert.ok(config.rpc.ethereum.fallbacks.length >= 20);
    assert.ok(Array.isArray(config.rpc.base.fallbacks));
    assert.ok(config.rpc.base.fallbacks.length >= 3);
    assert.strictEqual(config.retentionDays, 90);
});

test('config picks up env overrides', () => {
    process.env.BOT_TOKEN = 'envtoken';
    process.env.CHECK_INTERVAL_MINUTES = '15';
    process.env.RETENTION_DAYS = '30';
    process.env.ETHEREUM_RPC = 'https://my.eth.rpc';
    process.env.BASE_RPC = 'https://my.base.rpc';
    delete require.cache[require.resolve('./config')];
    const config = require('./config');

    assert.match(config.pollInterval, /\*\/15 /);
    assert.strictEqual(config.retentionDays, 30);
    assert.strictEqual(config.rpc.ethereum.fallbacks[0], 'https://my.eth.rpc');
    assert.strictEqual(config.rpc.base.fallbacks[0], 'https://my.base.rpc');
});
