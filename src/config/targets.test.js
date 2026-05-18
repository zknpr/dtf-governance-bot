const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { loadTargets, validateTargets } = require('./targets');

function tmpFile(name, contents) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'targets-'));
    const p = path.join(dir, name);
    fs.writeFileSync(p, contents);
    return p;
}

const validEntry = {
    name: 'Open Index DTF',
    chain: 'ethereum',
    address: '0xedebefe7179c5fc74853ad30147beecc20860579',
    channel: '@OpenIndexAlerts',
    governanceUrl: 'https://app.reserve.org/ethereum/index-dtf/abc/governance'
};

test('loads and normalizes a valid targets.json', () => {
    const p = tmpFile('targets.json', JSON.stringify([validEntry]));
    const targets = loadTargets(p);
    assert.strictEqual(targets.length, 1);
    assert.strictEqual(targets[0].chain, 'ethereum');
    assert.match(targets[0].address, /^0x[a-fA-F0-9]{40}$/);
});

test('throws when file is missing', () => {
    assert.throws(() => loadTargets('/no/such/file.json'), /ENOENT|not found/i);
});

test('throws when JSON is malformed', () => {
    const p = tmpFile('targets.json', '{not json');
    assert.throws(() => loadTargets(p), /JSON|parse/i);
});

test('throws when top-level is not an array', () => {
    const p = tmpFile('targets.json', JSON.stringify({}));
    assert.throws(() => loadTargets(p), /array/i);
});

test('rejects entry missing required field "chain"', () => {
    const bad = { ...validEntry };
    delete bad.chain;
    assert.throws(() => validateTargets([bad]), /chain/);
});

test('rejects unsupported chain', () => {
    const bad = { ...validEntry, chain: 'polygon' };
    assert.throws(() => validateTargets([bad]), /chain.*ethereum.*base/i);
});

test('rejects malformed address', () => {
    const bad = { ...validEntry, address: '0xnothex' };
    assert.throws(() => validateTargets([bad]), /address/i);
});

test('rejects duplicate (chain, address) pair', () => {
    const dup = { ...validEntry, name: 'Dup' };
    assert.throws(() => validateTargets([validEntry, dup]), /duplicate/i);
});

test('rejects non-https governanceUrl', () => {
    const bad = { ...validEntry, governanceUrl: 'http://example.com' };
    assert.throws(() => validateTargets([bad]), /https/i);
});

test('rejects governanceUrl with userinfo', () => {
    const bad = { ...validEntry, governanceUrl: 'https://user:pass@example.com/p' };
    assert.throws(() => validateTargets([bad]), /userinfo|credential/i);
});

test('accepts missing governanceUrl and missing startBlock', () => {
    const slim = { name: 'Slim', chain: 'base', address: validEntry.address, channel: '@x' };
    const [t] = validateTargets([slim]);
    assert.strictEqual(t.governanceUrl, undefined);
    assert.strictEqual(t.startBlock, undefined);
});

test('rejects ICAP-format (non-hex) address', () => {
    const bad = { ...validEntry, address: 'XE7338O073KYGTWWZN0F2WZ0R8PX5ZPPZS' };
    assert.throws(() => validateTargets([bad]), /hex|address/i);
});

test('rejects ENS-style (non-hex) address', () => {
    const bad = { ...validEntry, address: 'vitalik.eth' };
    assert.throws(() => validateTargets([bad]), /hex|address/i);
});

test('positive path produces an EIP-55 checksummed address (locks in normalization)', () => {
    const { getAddress } = require('ethers');
    const [t] = validateTargets([validEntry]);
    assert.strictEqual(t.address, getAddress(validEntry.address));
});
