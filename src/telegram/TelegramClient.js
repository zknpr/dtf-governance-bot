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
        this.bot.launch();
    }

    stop() {
        this.bot.stop();
    }
}

module.exports = TelegramClient;
