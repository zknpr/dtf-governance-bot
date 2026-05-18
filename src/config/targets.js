const fs = require('node:fs');
const { getAddress } = require('ethers');

const SUPPORTED_CHAINS = new Set(['ethereum', 'base']);

function validateUrl(url, fieldName) {
    let u;
    try { u = new URL(url); }
    catch { throw new Error(`${fieldName}: invalid URL`); }
    if (u.protocol !== 'https:') {
        throw new Error(`${fieldName}: only https:// URLs are allowed`);
    }
    if (u.username || u.password) {
        throw new Error(`${fieldName}: URLs with userinfo (credentials) are not allowed`);
    }
}

function validateChannel(channel, idx) {
    if (typeof channel !== 'string' || channel.trim() === '') {
        throw new Error(`target[${idx}].channel: must be a non-empty string`);
    }
}

function validateOne(t, idx) {
    if (typeof t !== 'object' || t === null || Array.isArray(t)) {
        throw new Error(`target[${idx}]: must be an object`);
    }
    if (typeof t.name !== 'string' || t.name.trim() === '') {
        throw new Error(`target[${idx}].name: required non-empty string`);
    }
    if (!SUPPORTED_CHAINS.has(t.chain)) {
        throw new Error(`target[${idx}].chain: must be one of ethereum, base (got ${JSON.stringify(t.chain)})`);
    }
    if (typeof t.address !== 'string' || !/^0x[a-fA-F0-9]{40}$/.test(t.address)) {
        throw new Error(`target[${idx}].address: must be a 0x-prefixed 40-character hex string (got ${JSON.stringify(t.address)})`);
    }
    validateChannel(t.channel, idx);
    if (t.governanceUrl !== undefined) validateUrl(t.governanceUrl, `target[${idx}].governanceUrl`);
    if (t.startBlock !== undefined) {
        if (!Number.isInteger(t.startBlock) || t.startBlock < 0) {
            throw new Error(`target[${idx}].startBlock: must be a non-negative integer`);
        }
    }
    return {
        ...t,
        address: getAddress(t.address)
    };
}

function validateTargets(arr) {
    if (!Array.isArray(arr)) {
        throw new Error('targets.json: top level must be an array');
    }
    const seen = new Set();
    const normalized = arr.map((t, i) => {
        const n = validateOne(t, i);
        const key = `${n.chain}:${n.address.toLowerCase()}`;
        if (seen.has(key)) {
            throw new Error(`target[${i}]: duplicate (chain, address) — ${n.chain}:${n.address}`);
        }
        seen.add(key);
        return n;
    });
    return normalized;
}

function loadTargets(filePath) {
    if (!fs.existsSync(filePath)) {
        throw new Error(`targets file not found: ${filePath}`);
    }
    let raw;
    try { raw = fs.readFileSync(filePath, 'utf8'); }
    catch (err) { throw new Error(`failed to read targets file: ${err.message}`); }
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch (err) { throw new Error(`targets.json: failed to parse JSON — ${err.message}`); }
    return validateTargets(parsed);
}

module.exports = { loadTargets, validateTargets };
