/**
 * Escapes HTML special characters to prevent XSS in Telegram messages.
 * Handles non-string inputs safely by converting to string first.
 *
 * @param {any} str - Input to escape (will be converted to string)
 * @returns {string} HTML-escaped string
 */
const escapeHTML = (str) => {
    // Handle null, undefined, and non-string types
    if (str === null || str === undefined) return '';
    if (typeof str !== 'string') {
        str = String(str);
    }
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
};

const formatNumber = (num) => {
    if (num === undefined || num === null) return '0';
    if (num >= 1000000) {
        return (num / 1000000).toFixed(1) + 'M';
    } else if (num >= 1000) {
        return (num / 1000).toFixed(1) + 'K';
    }
    return num.toFixed(2);
};

/**
 * Format seconds into human-readable time remaining.
 *
 * @param {number} seconds - Seconds remaining
 * @returns {string} Formatted string like "1 day 2 hours" or "45 minutes"
 */
const formatTimeRemaining = (seconds) => {
    if (seconds <= 0) return 'Ended';

    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);

    const parts = [];
    if (days > 0) parts.push(`${days} day${days !== 1 ? 's' : ''}`);
    if (hours > 0) parts.push(`${hours} hour${hours !== 1 ? 's' : ''}`);
    if (days === 0 && minutes > 0) parts.push(`${minutes} minute${minutes !== 1 ? 's' : ''}`);

    return parts.join(' ') || 'Less than a minute';
};

/**
 * Strip markdown formatting from text.
 *
 * @param {string} text - Raw text with markdown
 * @param {Object} options - Options for stripping
 * @param {boolean} options.removeFirstHeading - Whether to remove the first line if it's a heading
 * @returns {string} Clean text
 */
const stripMarkdown = (text, options = {}) => {
    if (!text) return '';
    let clean = text;

    // Remove first heading if requested (for proposals where title is separate)
    if (options.removeFirstHeading) {
        clean = clean.replace(/^#\s+.+?\n/, '');
    }

    // Strip Markdown images ![alt](url)
    clean = clean.replace(/!\[.*?\]\(.*?\)/g, '');
    // Strip Markdown links [text](url) -> text
    clean = clean.replace(/\[([^\]]+)\]\(.*?\)/g, '$1');
    // Remove headings #
    clean = clean.replace(/#+\s?/g, '');
    // Collapse whitespace
    clean = clean.replace(/[\r\n]+/g, ' ').trim();

    return clean;
};

module.exports = {
    escapeHTML,
    formatNumber,
    formatTimeRemaining,
    stripMarkdown
};
