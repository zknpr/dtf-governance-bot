const { JsonRpcProvider } = require('ethers');

/**
 * Sanitize an RPC URL for logging — keep host + path, drop credentials and query params.
 * (Many "free" RPC URLs embed an API key in the query string.)
 */
function sanitizeRpcUrl(url) {
    try {
        const u = new URL(url);
        u.username = '';
        u.password = '';
        u.search = '';
        return u.toString();
    } catch {
        return '[invalid url]';
    }
}

class ChainRotator {
    constructor(chain, { fallbacks, retry }, providerFactory) {
        if (!Array.isArray(fallbacks) || fallbacks.length === 0) {
            throw new Error(`ChainRotator(${chain}): fallbacks must be a non-empty array`);
        }
        this.chain = chain;
        this.endpoints = [...fallbacks];
        this.healthCooldownMs = retry && retry.healthCooldownMs ? retry.healthCooldownMs : 5 * 60 * 1000;
        this.unhealthyUntil = new Map();
        this.cursor = 0;
        this.factory = providerFactory;
        this.providerCache = new Map();
    }

    _isHealthy(url) {
        const t = this.unhealthyUntil.get(url);
        return !t || Date.now() >= t;
    }

    current() {
        const startUrl = this.endpoints[this.cursor];
        if (this._isHealthy(startUrl)) {
            return this._buildOrGet(startUrl);
        }
        for (let i = 1; i <= this.endpoints.length; i++) {
            const idx = (this.cursor + i) % this.endpoints.length;
            const url = this.endpoints[idx];
            if (this._isHealthy(url)) {
                this.cursor = idx;
                return this._buildOrGet(url);
            }
        }
        this.cursor = 0;
        return this._buildOrGet(this.endpoints[0]);
    }

    markUnhealthy() {
        const url = this.endpoints[this.cursor];
        this.unhealthyUntil.set(url, Date.now() + this.healthCooldownMs);
        this.cursor = (this.cursor + 1) % this.endpoints.length;
    }

    _buildOrGet(url) {
        if (!this.providerCache.has(url)) {
            this.providerCache.set(url, this.factory(url));
        }
        return this.providerCache.get(url);
    }
}

class ProviderManager {
    constructor(rpcConfig, providerFactory) {
        const factory = providerFactory || ((url) => new JsonRpcProvider(url));
        this.rotators = new Map();
        for (const [chain, chainCfg] of Object.entries(rpcConfig || {})) {
            this.rotators.set(chain, new ChainRotator(chain, chainCfg, factory));
        }
    }

    get(chain) {
        const r = this.rotators.get(chain);
        if (!r) throw new Error(`no provider configured for chain: ${chain}`);
        return r.current();
    }

    markUnhealthy(chain) {
        const r = this.rotators.get(chain);
        if (!r) return;
        r.markUnhealthy();
    }

    activeUrl(chain) {
        const r = this.rotators.get(chain);
        if (!r) return null;
        return sanitizeRpcUrl(r.endpoints[r.cursor]);
    }
}

module.exports = ProviderManager;
module.exports.sanitizeRpcUrl = sanitizeRpcUrl;
module.exports.ChainRotator = ChainRotator;
