const test = require('node:test');
const assert = require('node:assert');
const TelegramClient = require('./TelegramClient');

function fakeTelegraf() {
    const calls = { sendMessage: [], commands: {} };
    const inst = {
        telegram: {
            sendMessage: async (chatId, text, opts) => { calls.sendMessage.push({ chatId, text, opts }); }
        },
        command: (name, handler) => { calls.commands[name] = handler; },
        launch: async () => { calls.launched = true; },
        stop: () => { calls.stopped = true; }
    };
    return { inst, calls };
}

test('sendHTML delegates to telegraf.sendMessage with parse_mode: HTML', async () => {
    const { inst, calls } = fakeTelegraf();
    const c = new TelegramClient({ botToken: 't', getStatus: () => ({}) }, () => inst);
    await c.sendHTML('@chan', '<b>hi</b>', { disable_web_page_preview: true });
    assert.strictEqual(calls.sendMessage.length, 1);
    assert.strictEqual(calls.sendMessage[0].chatId, '@chan');
    assert.strictEqual(calls.sendMessage[0].text, '<b>hi</b>');
    assert.strictEqual(calls.sendMessage[0].opts.parse_mode, 'HTML');
    assert.strictEqual(calls.sendMessage[0].opts.disable_web_page_preview, true);
});

test('registers /status command on construction', async () => {
    const { inst, calls } = fakeTelegraf();
    new TelegramClient({ botToken: 't', getStatus: () => ({ proposals: 3 }) }, () => inst);
    assert.strictEqual(typeof calls.commands.status, 'function');

    let replied = null;
    const ctx = { reply: async (text, opts) => { replied = { text, opts }; } };
    await calls.commands.status(ctx);
    assert.match(replied.text, /proposals.*3/i);
});

test('start() launches the bot, stop() stops it', async () => {
    const { inst, calls } = fakeTelegraf();
    const c = new TelegramClient({ botToken: 't', getStatus: () => ({}) }, () => inst);
    await c.start();
    c.stop();
    assert.strictEqual(calls.launched, true);
    assert.strictEqual(calls.stopped, true);
});
