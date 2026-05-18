// OnchainMonitor — module-scope helpers for on-chain governance alerts.
//
// This file exports only the static helpers and the payload builder used by
// the monitor. The class with tick()/_scanForNewProposals/state-check logic
// lands in the next two commits, keeping each commit small and reviewable.

const { escapeHTML, formatTimeRemaining, stripMarkdown } = require('../utils/formatter');
const { PROPOSAL_STATES, STATE_ALERT_IDS, FINAL_STATES } = require('../config/constants');

/**
 * Minimal OpenZeppelin Governor ABI used by the monitor:
 *   - ProposalCreated event: emitted when a new governance proposal is created.
 *     We index by this event to discover proposals.
 *   - state(uint256) view: returns the ProposalState enum (0-7) we map via
 *     PROPOSAL_STATES to drive state-change alerts (Succeeded/Queued/Executed/Defeated).
 */
const GOVERNOR_ABI = [
    'event ProposalCreated(uint256 proposalId, address proposer, address[] targets, uint256[] values, string[] signatures, bytes[] calldatas, uint256 voteStart, uint256 voteEnd, string description)',
    'function state(uint256 proposalId) view returns (uint8)'
];

// Time constants in seconds for ending alerts.
const SEC_24H = 86400;
const SEC_1H = 3600;

/**
 * Ending alert thresholds. The monitor will fire one alert per id at most:
 *   - '1d' when ~24h remain before vote_end
 *   - '1h' when ~1h remains before vote_end
 * The order matters: the later (1h) supersedes the earlier (1d) in the lifecycle.
 */
const ENDING_ALERTS = [
    { id: '1d', sec: SEC_24H, label: '1 day' },
    { id: '1h', sec: SEC_1H, label: '1 hour' }
];

// ---------------------------------------------------------------------------
// Retry classification
//
// On-chain RPC providers are flaky. We classify errors as retryable based on
// (a) ethers v6 error codes and (b) substrings in the lowercased error message.
// Anything not matching is treated as non-retryable to avoid masking real bugs.
// ---------------------------------------------------------------------------

// Set of ethers v6 / generic error codes considered transient.
const RETRYABLE_CODES = new Set(['UNKNOWN_ERROR', 'SERVER_ERROR', 'TIMEOUT', 'BAD_DATA']);

// Substrings we look for in the (lowercased) error message to flag a transient failure.
const RETRYABLE_PATTERNS = [
    '-32603', 'no response', 'missing response',           // RPC-level / JSON-RPC internal errors
    '502', '503', 'bad gateway', 'bad response',           // HTTP gateway errors from RPC providers
    'enotfound', 'eai_again',                              // DNS resolution failures
    'econnrefused', 'econnreset',                          // TCP-level connection issues
    'could not coalesce error', 'temporary internal error' // ethers / Alchemy specific transient messages
];

/**
 * Determines whether an error from an RPC call is transient and worth retrying.
 *
 * Recognized transient signals (any one is sufficient):
 *   - error.code is in RETRYABLE_CODES (e.g. ethers TIMEOUT / SERVER_ERROR).
 *   - error.message contains any of RETRYABLE_PATTERNS (case-insensitive).
 *   - error.error.code === 19 (specific JSON-RPC internal error sometimes returned
 *     nested by ethers wrappers).
 *
 * @param {Error|{code?:string,message?:string,error?:{code?:number}}} error
 * @returns {boolean} true if retrying may succeed; false if the error is likely terminal.
 */
function isRetryableError(error) {
    // Defensive: callers may pass an Error or a plain object.
    const msg = (error.message || '').toLowerCase();
    const code = error.code || '';

    // Fast path: known transient error code.
    if (RETRYABLE_CODES.has(code)) return true;

    // Slow path: substring search over lowercased message.
    if (RETRYABLE_PATTERNS.some(p => msg.includes(p))) return true;

    // Some libraries nest the real RPC error one level deep. Code 19 is a
    // known JSON-RPC "internal error" we've seen from a couple of providers.
    if (error.error && error.error.code === 19) return true;

    return false;
}

/**
 * Extract a human-readable title from a proposal description.
 *
 * Strategy:
 *   1. If the description starts with a markdown H1 (`# Title`), use that.
 *   2. Otherwise fall back to the first non-empty line, truncated to 80 chars.
 *   3. If the description is empty/null, return '(untitled)'.
 *
 * The H1 result is also length-capped (120 chars) so a runaway heading cannot
 * blow up a Telegram message.
 *
 * @param {string} description - The raw proposal description (markdown).
 * @returns {string} A title suitable for headers (already-trimmed plain text).
 */
function extractTitle(description) {
    if (!description) return '(untitled)';

    // Match a markdown H1 anywhere in the description (multiline).
    // Captures the heading text after `# ` until end of line.
    const m = description.match(/^\s*#\s+(.+)$/m);
    if (m) return m[1].trim().slice(0, 120);

    // Fallback: first line of the description, truncated.
    return description.trim().split('\n')[0].slice(0, 80);
}

/**
 * Map of alert id -> short human label used as the message subtitle.
 * Keys cover the full proposal lifecycle:
 *   - 'new'       : ProposalCreated observed on-chain
 *   - 'started'   : Pending -> Active transition (voting opens)
 *   - '1d' / '1h' : countdown reminders before vote_end
 *   - 'ended'     : Active -> non-Active terminal-ish transition
 *   - 'succeeded' / 'queued' / 'executed' / 'defeated' : Governor state transitions
 */
const ALERT_LABELS = {
    new:       '🆕 New proposal',
    started:   '🗳️ Voting started',
    '1d':      '⏰ Voting ends in 1 day',
    '1h':      '⏰ Voting ends in 1 hour',
    ended:     '🏁 Voting ended',
    succeeded: '✅ Proposal succeeded',
    queued:    '📋 Proposal queued',
    executed:  '🎉 Proposal executed',
    defeated:  '❌ Proposal defeated'
};

/**
 * Build the Telegram HTML payload for a given alert.
 *
 * All user/AI/on-chain text is run through escapeHTML() because Telegram's
 * HTML parser rejects bare `<`, `>` and `&` with "400: can't parse entities".
 *
 * Layout (in order, blank lines used as section separators):
 *   <b>{target.name}</b> — {label}
 *
 *   <b>{title}</b>
 *   Proposer: <code>{proposer}</code>
 *   Proposal ID: <code>{proposal_id}</code>
 *   State: {stateName}            (if provided)
 *   Time left: {formatTimeRemaining(...)}  (if vote_end is in the future)
 *
 *   {stripped-and-escaped description, capped at 500 chars}
 *
 *   <a href="{governanceUrl}">Open in Reserve app</a>
 *
 * @param {Object} args
 * @param {string} args.alert - Alert id (key of ALERT_LABELS).
 * @param {{name:string, governanceUrl?:string}} args.target - Target governor metadata.
 * @param {{proposal_id?:string|number, title?:string, proposer?:string, vote_end?:number, description?:string}} args.proposal
 * @param {string} [args.stateName] - Optional human-readable state (e.g. 'Active').
 * @returns {string} Newline-joined HTML string safe for Telegram parse_mode=HTML.
 */
function buildPayload({ alert, target, proposal, stateName }) {
    // Label lookup; if a caller passes an unknown alert id we degrade gracefully
    // by showing the raw id rather than throwing.
    const label = ALERT_LABELS[alert] || alert;
    const lines = [];

    // Header line: bolded target name + dash + alert label (label is a literal
    // we control, so it does not need escaping).
    lines.push(`<b>${escapeHTML(target.name)}</b> — ${label}`);
    lines.push('');

    // Body block: title, proposer, id, optional state and time-left.
    if (proposal.title) lines.push(`<b>${escapeHTML(proposal.title)}</b>`);
    if (proposal.proposer) lines.push(`Proposer: <code>${escapeHTML(proposal.proposer)}</code>`);
    if (proposal.proposal_id) lines.push(`Proposal ID: <code>${escapeHTML(String(proposal.proposal_id))}</code>`);

    if (stateName) {
        lines.push(`State: ${escapeHTML(stateName)}`);
    }

    if (proposal.vote_end) {
        // vote_end is a unix timestamp (seconds). Only show "Time left" if it's
        // in the future — for ended/historical proposals this line is omitted.
        const now = Math.floor(Date.now() / 1000);
        const left = proposal.vote_end - now;
        if (left > 0) {
            lines.push(`Time left: ${formatTimeRemaining(left)}`);
        }
    }

    // Description snippet: strip markdown first, then escape. We cap at 500
    // chars to keep total message under Telegram's ~4096-char limit even with
    // long titles/URLs.
    if (proposal.description) {
        const snippet = stripMarkdown(proposal.description).slice(0, 500);
        if (snippet.trim()) {
            lines.push('');
            lines.push(escapeHTML(snippet));
        }
    }

    // Footer link to the Reserve governance UI. The URL itself is escaped to
    // neutralize any unexpected HTML chars in target config.
    if (target.governanceUrl) {
        lines.push('');
        lines.push(`<a href="${escapeHTML(target.governanceUrl)}">Open in Reserve app</a>`);
    }

    return lines.join('\n');
}

module.exports = {
    GOVERNOR_ABI,
    ENDING_ALERTS,
    SEC_24H,
    SEC_1H,
    isRetryableError,
    extractTitle,
    buildPayload,
    ALERT_LABELS,
    PROPOSAL_STATES,
    STATE_ALERT_IDS,
    FINAL_STATES
};
