/**
 * Simple metrics collection for monitoring bot health and performance.
 * Stores counters that can be logged or exposed via /status command.
 *
 * Thread-safe: All operations are atomic (single JS thread).
 * Memory-bounded: Uses fixed counter structure, no unbounded growth.
 */
class Metrics {
    constructor() {
        this.counters = {
            // Cache metrics
            cacheHits: 0,
            cacheMisses: 0,

            // Alert metrics
            alertsSent: 0,
            alertFailures: 0,
            sniperAlertsSent: 0,

            // Vote metrics
            votesCast: 0,
            votesFailed: 0,

            // API metrics
            snapshotApiCalls: 0,
            snapshotApiErrors: 0,
            rpcCalls: 0,
            rpcErrors: 0,

            // AI metrics
            aiSummariesGenerated: 0,
            aiSummariesFailed: 0,

            // DB metrics
            dbWrites: 0,
            dbWriteRetries: 0,
            dbWriteFailures: 0
        };

        this.startTime = Date.now();
    }

    /**
     * Increment a counter by 1 (or specified amount).
     * @param {string} name - Counter name
     * @param {number} amount - Amount to increment (default: 1)
     */
    inc(name, amount = 1) {
        if (this.counters.hasOwnProperty(name)) {
            this.counters[name] += amount;
        } else {
            console.warn(`⚠️ Unknown metric: ${name}`);
        }
    }

    /**
     * Public alias for inc(). The rest of the codebase (AlertDispatcher,
     * OnchainMonitor, index.js) calls metrics.increment(name); keep both
     * names available so callers don't silently TypeError.
     * @param {string} name - Counter name
     * @param {number} amount - Amount to increment (default: 1)
     */
    increment(name, amount = 1) {
        return this.inc(name, amount);
    }

    /**
     * Get current value of a counter.
     * @param {string} name - Counter name
     * @returns {number} Counter value
     */
    get(name) {
        return this.counters[name] || 0;
    }

    /**
     * Calculate cache hit rate.
     * @returns {string} Hit rate as percentage string
     */
    getCacheHitRate() {
        const total = this.counters.cacheHits + this.counters.cacheMisses;
        if (total === 0) return 'N/A';
        return ((this.counters.cacheHits / total) * 100).toFixed(1) + '%';
    }

    /**
     * Get uptime in human-readable format.
     * @returns {string} Uptime string
     */
    getUptime() {
        const seconds = Math.floor((Date.now() - this.startTime) / 1000);
        const days = Math.floor(seconds / 86400);
        const hours = Math.floor((seconds % 86400) / 3600);
        const minutes = Math.floor((seconds % 3600) / 60);

        const parts = [];
        if (days > 0) parts.push(`${days}d`);
        if (hours > 0) parts.push(`${hours}h`);
        if (minutes > 0) parts.push(`${minutes}m`);
        return parts.join(' ') || '&lt; 1m';
    }

    /**
     * Format metrics for display in Telegram message.
     * @returns {string} HTML-formatted metrics summary
     */
    toTelegramString() {
        const c = this.counters;
        return [
            `📊 <b>Bot Metrics</b>`,
            ``,
            `<b>Uptime:</b> ${this.getUptime()}`,
            `<b>Cache Hit Rate:</b> ${this.getCacheHitRate()}`,
            ``,
            `<b>Alerts:</b> ${c.alertsSent} sent, ${c.alertFailures} failed`,
            `<b>Sniper Alerts:</b> ${c.sniperAlertsSent}`,
            `<b>Votes:</b> ${c.votesCast} cast, ${c.votesFailed} failed`,
            ``,
            `<b>API Calls:</b>`,
            `  Snapshot: ${c.snapshotApiCalls} (${c.snapshotApiErrors} errors)`,
            `  RPC: ${c.rpcCalls} (${c.rpcErrors} errors)`,
            `  AI: ${c.aiSummariesGenerated} (${c.aiSummariesFailed} failed)`,
            ``,
            `<b>DB:</b> ${c.dbWrites} writes (${c.dbWriteRetries} retries, ${c.dbWriteFailures} failures)`
        ].join('\n');
    }

    /**
     * Reset all counters (useful for testing).
     */
    reset() {
        for (const key of Object.keys(this.counters)) {
            this.counters[key] = 0;
        }
        this.startTime = Date.now();
    }
}

// Singleton instance for global access
const metrics = new Metrics();

module.exports = metrics;
