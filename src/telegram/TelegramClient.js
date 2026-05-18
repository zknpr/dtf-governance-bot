const { Telegraf } = require('telegraf');

class TelegramClient {
    /**
     * @param {Object} opts
     * @param {string} opts.botToken
     * @param {() => Object} opts.getStatus  // returns status object for /status
     * @param {Function} [telegrafFactory]   // for testing: (token) => Telegraf-like instance
     */
    constructor({ botToken, getStatus }, telegrafFactory) {
        if (!botToken) throw new Error('TelegramClient: botToken is required');
        this.getStatus = getStatus || (() => ({}));
        this.bot = (telegrafFactory ? telegrafFactory(botToken) : new Telegraf(botToken));
        this._registerStatusCommand();
    }

    _registerStatusCommand() {
        this.bot.command('status', async (ctx) => {
            const s = this.getStatus();
            const lines = [
                '<b>dtf-governance-bot status</b>',
                `proposals tracked: ${s.proposals ?? '?'}`,
                `alerts sent: ${s.alertsSent ?? '?'}`,
                `alert failures: ${s.alertFailures ?? '?'}`,
                `uptime: ${s.uptime ?? '?'}`
            ];
            await ctx.reply(lines.join('\n'), { parse_mode: 'HTML' });
        });
    }

    async sendHTML(chatId, text, opts = {}) {
        return this.bot.telegram.sendMessage(chatId, text, {
            parse_mode: 'HTML',
            ...opts
        });
    }

    async start() {
        // launch() promise resolves only after stop(); fire-and-forget.
        // Attach a catch so transient Telegram errors (e.g. 401 on getMe during
        // a token rotation, or a network blip during long-poll) don't crash the
        // process via an unhandled rejection. Errors are logged for ops visibility.
        const p = this.bot.launch();
        if (p && typeof p.catch === 'function') {
            p.catch((err) => {
                console.error('[telegram] launch/long-poll error:', err && err.message ? err.message : err);
            });
        }
    }

    stop() {
        // Telegraf throws "Bot is not running!" if stop() is called before a
        // successful launch (e.g. if the token was rejected during start()).
        // Swallow that specific case so shutdown always proceeds; rethrow other errors.
        try {
            this.bot.stop();
        } catch (err) {
            const msg = err && err.message ? err.message : '';
            if (!/not running/i.test(msg)) throw err;
        }
    }
}

module.exports = TelegramClient;
