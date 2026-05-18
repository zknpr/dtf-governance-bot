const test = require('node:test');
const assert = require('node:assert');
const AlertDispatcher = require('./AlertDispatcher');

function fakeClient() {
    const calls = [];
    return {
        calls,
        sendHTML: async (chatId, text, opts) => { calls.push({ chatId, text, opts }); }
    };
}

function fakeFailingClient(failOn) {
    const calls = [];
    return {
        calls,
        sendHTML: async (chatId, text, opts) => {
            calls.push({ chatId, text, opts });
            if (chatId === failOn) throw new Error(`telegram ${failOn} broken`);
        }
    };
}

function fakeMetrics() {
    return { alertFailures: 0, increment(name) { this[name]++; } };
}

test('send delivers to target channel and (when configured) mirror group', async () => {
    const client = fakeClient();
    const metrics = fakeMetrics();
    const d = new AlertDispatcher({ client, metrics, groupChatId: '-1001', adminChatId: null });
    await d.send({ name: 'OI', channel: '@chan' }, '<b>hi</b>');
    assert.strictEqual(client.calls.length, 2);
    assert.strictEqual(client.calls[0].chatId, '@chan');
    assert.strictEqual(client.calls[1].chatId, '-1001');
});

test('send without groupChatId only delivers to target', async () => {
    const client = fakeClient();
    const metrics = fakeMetrics();
    const d = new AlertDispatcher({ client, metrics, groupChatId: null, adminChatId: null });
    await d.send({ name: 'OI', channel: '@chan' }, 'x');
    assert.strictEqual(client.calls.length, 1);
    assert.strictEqual(client.calls[0].chatId, '@chan');
});

test('mirror failure does NOT propagate to caller and does NOT increment alertFailures', async () => {
    const client = fakeFailingClient('-1001');
    const metrics = fakeMetrics();
    const d = new AlertDispatcher({ client, metrics, groupChatId: '-1001', adminChatId: null });
    await d.send({ name: 'OI', channel: '@chan' }, 'x');
    assert.strictEqual(metrics.alertFailures, 0);
});

test('primary failure increments alertFailures and rethrows', async () => {
    const client = fakeFailingClient('@chan');
    const metrics = fakeMetrics();
    const d = new AlertDispatcher({ client, metrics, groupChatId: null, adminChatId: null });
    await assert.rejects(() => d.send({ name: 'OI', channel: '@chan' }, 'x'), /telegram.*broken/);
    assert.strictEqual(metrics.alertFailures, 1);
});

test('primary failure pings admin if ADMIN_CHAT_ID is set', async () => {
    const calls = [];
    const client = {
        sendHTML: async (chatId, text) => {
            calls.push({ chatId, text });
            if (chatId === '@chan') throw new Error('boom');
        }
    };
    const metrics = fakeMetrics();
    const d = new AlertDispatcher({ client, metrics, groupChatId: null, adminChatId: '@admin' });
    await assert.rejects(() => d.send({ name: 'OI', channel: '@chan' }, 'x'));
    const adminCalls = calls.filter(c => c.chatId === '@admin');
    assert.strictEqual(adminCalls.length, 1);
    assert.match(adminCalls[0].text, /OI.*boom/);
});
