const test = require('node:test');
const assert = require('node:assert');
const ProviderManager = require('./ProviderManager');

function fakeProviderFactory() {
    return (url) => ({ url, fake: true });
}

test('get returns a provider for a configured chain', () => {
    const pm = new ProviderManager(
        { ethereum: { fallbacks: ['https://eth.x'], retry: { healthCooldownMs: 1000 } } },
        fakeProviderFactory()
    );
    const p = pm.get('ethereum');
    assert.strictEqual(p.fake, true);
    assert.strictEqual(p.url, 'https://eth.x');
});

test('get throws for an unknown chain', () => {
    const pm = new ProviderManager({ ethereum: { fallbacks: ['https://eth.x'], retry: {} } }, fakeProviderFactory());
    assert.throws(() => pm.get('polygon'), /no provider.*polygon/i);
});

test('markUnhealthy rotates to the next endpoint', () => {
    const pm = new ProviderManager(
        { ethereum: { fallbacks: ['https://a', 'https://b'], retry: { healthCooldownMs: 1000 } } },
        fakeProviderFactory()
    );
    const first = pm.get('ethereum');
    assert.strictEqual(first.url, 'https://a');
    pm.markUnhealthy('ethereum');
    const second = pm.get('ethereum');
    assert.strictEqual(second.url, 'https://b');
});

test('healthy endpoints come back after cooldown', () => {
    const pm = new ProviderManager(
        { ethereum: { fallbacks: ['https://a', 'https://b'], retry: { healthCooldownMs: 50 } } },
        fakeProviderFactory()
    );
    pm.markUnhealthy('ethereum');                 // 'a' is now unhealthy
    assert.strictEqual(pm.get('ethereum').url, 'https://b');
    pm.markUnhealthy('ethereum');                 // 'b' is now unhealthy too
    return new Promise((resolve) => {
        setTimeout(() => {
            assert.strictEqual(pm.get('ethereum').url, 'https://a');
            resolve();
        }, 60);
    });
});

test('sanitizeRpcUrl masks api keys and rejects userinfo', () => {
    const { sanitizeRpcUrl } = require('./ProviderManager');
    assert.strictEqual(sanitizeRpcUrl('https://eth.example.com/'), 'https://eth.example.com/');
    assert.strictEqual(
        sanitizeRpcUrl('https://eth.example.com/?apikey=secret'),
        'https://eth.example.com/'
    );
    assert.strictEqual(
        sanitizeRpcUrl('https://user:pw@eth.example.com/'),
        'https://eth.example.com/'
    );
});
