class AlertDispatcher {
    /**
     * @param {Object} opts
     * @param {{ sendHTML: Function }} opts.client - TelegramClient
     * @param {Object} opts.metrics - metrics object with increment(name)
     * @param {string|null} opts.groupChatId
     * @param {string|null} opts.adminChatId
     */
    constructor({ client, metrics, groupChatId = null, adminChatId = null }) {
        if (!client || typeof client.sendHTML !== 'function') {
            throw new Error('AlertDispatcher: client.sendHTML is required');
        }
        this.client = client;
        this.metrics = metrics || { increment() {} };
        this.groupChatId = groupChatId;
        this.adminChatId = adminChatId;
    }

    async send(target, htmlPayload, sendOpts = {}) {
        const opts = { disable_web_page_preview: true, ...sendOpts };

        try {
            await this.client.sendHTML(target.channel, htmlPayload, opts);
        } catch (err) {
            this.metrics.increment('alertFailures');
            if (this.adminChatId) {
                const msg = `⚠️ <b>Alert send failed</b> — ${target.name} (${target.channel}): ${escape(err.message)}`;
                try {
                    await this.client.sendHTML(this.adminChatId, msg, { disable_web_page_preview: true });
                } catch { /* swallow */ }
            }
            throw err;
        }

        if (this.groupChatId) {
            try {
                await this.client.sendHTML(this.groupChatId, htmlPayload, opts);
            } catch { /* mirror failure is non-fatal */ }
        }
    }
}

function escape(s) {
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

module.exports = AlertDispatcher;
