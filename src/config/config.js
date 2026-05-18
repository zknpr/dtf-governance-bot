require('dotenv').config();

const ETHEREUM_FALLBACKS = [
    "https://eth.drpc.org",
    "https://1rpc.io/eth",
    "https://ethereum-rpc.publicnode.com",
    "https://cloudflare-eth.com",
    "https://rpc.flashbots.net",
    "https://rpc.mevblocker.io",
    "https://eth-mainnet.public.blastapi.io",
    "https://ethereum.blockpi.network/v1/rpc/public",
    "https://rpc.gateway.fm",
    "https://rpc.liquify.com/eth",
    "https://eth-mainnet.gateway.pokt.network/v1/lb/611156b4a585a20035148406",
    "https://eth.api.onfinality.io/public",
    "https://endpoints.omniatech.io/v1/eth/mainnet/public",
    "https://api.securerpc.com/v1",
    "https://eth.merkle.io",
    "https://rpc.payload.de",
    "https://main-light.eth.linkpool.io",
    "https://api.mycryptoapi.com/eth",
    "https://eth.rpc.blxrbdn.com",
    "https://uk.rpc.blxrbdn.com",
    "https://singapore.rpc.blxrbdn.com",
    "https://virginia.rpc.blxrbdn.com",
    "https://rpc.builder0x69.io",
    "https://eth.rpc.blocksec.com",
    "https://rpc.beaverbuild.org",
    "https://eth1.lava.build",
    "https://ethereum.rpc.subquery.network/public",
    "https://ethereumnodelight.app.runonflux.io",
    "https://ethereum-public.nodies.app",
    "https://api.noderpc.xyz/ethereum/mainnet/public",
    "https://0xrpc.io/eth",
    "https://eth.meowrpc.com",
    "https://rpc.notadegen.com/eth",
    "https://eth-mainnet-public.dwellir.com",
    "https://rpc.public.curie.radiumblock.co/http/ethereum",
    "https://rpc.coinsdo.net/eth"
];

const BASE_FALLBACKS = [
    "https://mainnet.base.org",
    "https://base.drpc.org",
    "https://base-rpc.publicnode.com",
    "https://1rpc.io/base",
    "https://base.blockpi.network/v1/rpc/public",
    "https://base.meowrpc.com",
    "https://base.api.onfinality.io/public"
];

function buildRpcList(envOverride, fallbacks) {
    return envOverride ? [envOverride, ...fallbacks] : [...fallbacks];
}

module.exports = {
    botToken: process.env.BOT_TOKEN,
    botUsername: process.env.BOT_USERNAME || null,
    adminChatId: process.env.ADMIN_CHAT_ID || null,
    groupChatId: process.env.GROUP_CHAT_ID || null,

    dbPath: process.env.DB_PATH || './data/state.db',
    logLevel: (process.env.LOG_LEVEL || 'info').toLowerCase(),
    retentionDays: parseInt(process.env.RETENTION_DAYS, 10) || 90,

    pollInterval: `*/${process.env.CHECK_INTERVAL_MINUTES || 5} * * * *`,
    pruneInterval: '0 * * * *',

    rpc: {
        ethereum: {
            fallbacks: buildRpcList(process.env.ETHEREUM_RPC, ETHEREUM_FALLBACKS),
            retry: { maxRetries: 3, baseDelayMs: 1000, maxDelayMs: 8000, healthCooldownMs: 300000 }
        },
        base: {
            fallbacks: buildRpcList(process.env.BASE_RPC, BASE_FALLBACKS),
            retry: { maxRetries: 3, baseDelayMs: 1000, maxDelayMs: 8000, healthCooldownMs: 300000 }
        }
    },

    api: {
        timeoutMs: 12000,
        backgroundTimeoutMs: 20000,
        retries: 2,
        backgroundRetries: 3,
        backoffMs: 1500
    }
};
