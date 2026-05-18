const { test } = require('node:test');
const assert = require('node:assert');

const { formatTimeRemaining, escapeHTML } = require('./formatter');


test('formatTimeRemaining', async (t) => {
    await t.test('should return "Ended" for zero or negative seconds', () => {
        assert.strictEqual(formatTimeRemaining(0), 'Ended');
        assert.strictEqual(formatTimeRemaining(-1), 'Ended');
        assert.strictEqual(formatTimeRemaining(-100), 'Ended');
    });

    await t.test('should return "Less than a minute" for seconds < 60', () => {
        assert.strictEqual(formatTimeRemaining(30), 'Less than a minute');
        assert.strictEqual(formatTimeRemaining(59), 'Less than a minute');
    });

    await t.test('should format minutes correctly', () => {
        assert.strictEqual(formatTimeRemaining(60), '1 minute');
        assert.strictEqual(formatTimeRemaining(120), '2 minutes');
        assert.strictEqual(formatTimeRemaining(150), '2 minutes'); // 2 mins 30 secs
        assert.strictEqual(formatTimeRemaining(3540), '59 minutes');
    });

    await t.test('should format hours correctly', () => {
        assert.strictEqual(formatTimeRemaining(3600), '1 hour');
        assert.strictEqual(formatTimeRemaining(7200), '2 hours');
    });

    await t.test('should format hours and minutes correctly', () => {
        assert.strictEqual(formatTimeRemaining(3660), '1 hour 1 minute');
        assert.strictEqual(formatTimeRemaining(3720), '1 hour 2 minutes');
        assert.strictEqual(formatTimeRemaining(7320), '2 hours 2 minutes');
    });

    await t.test('should format days correctly', () => {
        assert.strictEqual(formatTimeRemaining(86400), '1 day');
        assert.strictEqual(formatTimeRemaining(172800), '2 days');
    });

    await t.test('should format days and hours correctly', () => {
        assert.strictEqual(formatTimeRemaining(90000), '1 day 1 hour');
        assert.strictEqual(formatTimeRemaining(93600), '1 day 2 hours');
        assert.strictEqual(formatTimeRemaining(180000), '2 days 2 hours');
    });

    await t.test('should omit minutes when days are present', () => {
        // 1 day, 0 hours, 1 minute -> "1 day"
        assert.strictEqual(formatTimeRemaining(86460), '1 day');

        // 1 day, 1 hour, 1 minute -> "1 day 1 hour"
        assert.strictEqual(formatTimeRemaining(90060), '1 day 1 hour');
    });
});

test('escapeHTML', async (t) => {
    await t.test('should handle null and undefined', () => {
        assert.strictEqual(escapeHTML(null), '');
        assert.strictEqual(escapeHTML(undefined), '');
    });

    await t.test('should return plain string unchanged', () => {
        assert.strictEqual(escapeHTML('Hello World'), 'Hello World');
    });

    await t.test('should escape <, >, &, ", and \'', () => {
        assert.strictEqual(
            escapeHTML('<script>alert("XSS") & \'more\'</script>'),
            '&lt;script&gt;alert(&quot;XSS&quot;) &amp; &#039;more&#039;&lt;/script&gt;'
        );
    });

    await t.test('should handle non-string inputs', () => {
        assert.strictEqual(escapeHTML(123), '123');
        assert.strictEqual(escapeHTML(true), 'true');
    });

    await t.test('should escape mixed content', () => {
        assert.strictEqual(escapeHTML('1 < 2 & 5 > 4'), '1 &lt; 2 &amp; 5 &gt; 4');
    });
});
