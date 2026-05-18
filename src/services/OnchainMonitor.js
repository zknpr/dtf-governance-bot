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

// ---------------------------------------------------------------------------
// OnchainMonitor — orchestrates per-target ticks: scan ProposalCreated events,
// dispatch "new" alerts, persist state, advance last_seen_block. State-change
// and ending alerts are layered on in Task 11 via _checkTrackedProposals.
// ---------------------------------------------------------------------------
class OnchainMonitor {
    /**
     * @param {Object} deps
     * @param {Array}  deps.targets         - Validated governor target list
     *                                        (each: {name, chain, address, channel, governanceUrl?, startBlock?}).
     * @param {Object} deps.providerManager - ProviderManager: .get(chain) -> ethers Provider,
     *                                        .markUnhealthy(chain) rotates to next fallback.
     * @param {Object} deps.store           - Store: onchain_proposals + last_seen_blocks persistence.
     * @param {Object} deps.dispatcher      - AlertDispatcher: .send(target, payload) delivers + mirrors.
     * @param {Function} [deps.contractFactory] - (address, abi, provider) => Contract.
     *                                            Override is for tests; default constructs ethers.Contract.
     * @param {Object}   [deps.metrics]     - Optional { increment(name) } counter sink.
     * @param {Object}   [deps.logger]      - Optional logger (defaults to console).
     */
    constructor({ targets, providerManager, store, dispatcher, contractFactory, metrics, logger }) {
        // Fail fast on misconfiguration — the cron caller should not feed us bad input.
        if (!Array.isArray(targets)) throw new Error('OnchainMonitor: targets required');
        this.targets = targets;
        this.providerManager = providerManager;
        this.store = store;
        this.dispatcher = dispatcher;
        // Lazy require so unit tests that inject a contractFactory never load ethers.
        const { Contract } = require('ethers');
        this.contractFactory = contractFactory || ((addr, abi, prov) => new Contract(addr, abi, prov));
        // No-op metrics if the host app doesn't pass one (keeps tests simple).
        this.metrics = metrics || { increment() {} };
        this.logger = logger || console;
    }

    /**
     * Run one polling cycle across every configured target.
     *
     * Uses Promise.allSettled so a single failing chain/provider/target cannot
     * starve the rest of the lineup. Per-target errors are surfaced via the
     * logger but never propagated — the cron caller treats tick() as best-effort.
     */
    async tick() {
        const results = await Promise.allSettled(this.targets.map(t => this._tickTarget(t)));
        for (const r of results) {
            if (r.status === 'rejected') {
                // Log the underlying message so providers (RPC errors) are surfaced
                // without dumping a full stack into the cron-job feed every minute.
                this.logger.error('OnchainMonitor: target tick failed:', r.reason && r.reason.message);
            }
        }
    }

    /**
     * Process a single target: resolve provider, build a contract handle, scan
     * for new proposals, then (when Task 11 lands) check tracked proposals for
     * state transitions and ending alerts.
     *
     * @param {Object} target - Validated target row.
     */
    async _tickTarget(target) {
        const provider = this.providerManager.get(target.chain);
        const governor = this.contractFactory(target.address, GOVERNOR_ABI, provider);
        await this._scanForNewProposals(target, provider, governor);
        // Soft hook: Task 11 will define _checkTrackedProposals on the prototype.
        // Until then `typeof` guard keeps this commit a no-op for state alerts.
        if (typeof this._checkTrackedProposals === 'function') {
            await this._checkTrackedProposals(target, governor);
        }
    }

    /**
     * Scan the chain for any new ProposalCreated events emitted since the last
     * successful tick, persist them, and dispatch a "new" alert exactly once.
     *
     * Block range strategy:
     *   - toBlock   = provider.getBlockNumber() (chain head, inclusive).
     *   - fromBlock = stored last_seen_block (inclusive of next), or
     *                 target.startBlock - 1 on first-ever run with a configured
     *                 start, or (toBlock - 1) for a "start from now-ish" default
     *                 (we still always advance last_seen_block to toBlock at
     *                 the end so the next tick is a strict forward delta).
     *
     * Idempotency: markAlertSent atomically appends 'new' to alerts_sent and
     * returns false if already present, so re-runs after a crash do not
     * re-emit the same alert.
     *
     * @param {Object} target
     * @param {Object} provider - ethers-compatible provider with getBlockNumber.
     * @param {Object} governor - Contract handle exposing queryFilter.
     */
    async _scanForNewProposals(target, provider, governor) {
        const toBlock = await provider.getBlockNumber();
        let fromBlock = await this.store.getLastSeenBlock(target.chain, target.address);
        if (fromBlock === null) {
            // First tick for this governor: prefer explicit startBlock, else
            // start from "now" minus one so the next call scans only [toBlock, toBlock].
            if (target.startBlock !== undefined) {
                fromBlock = target.startBlock - 1;
            } else {
                fromBlock = toBlock - 1;
            }
        }
        // Nothing new to scan (chain hasn't advanced or fromBlock raced ahead).
        if (toBlock <= fromBlock) return;

        // Wrap the RPC call in retry/rotation: providers are flaky and a single
        // 502 should not skip a block range.
        const events = await this._withRetry(
            () => governor.queryFilter('ProposalCreated', fromBlock + 1, toBlock),
            target.chain,
            'queryFilter(ProposalCreated)'
        );

        for (const ev of (events || [])) {
            // Defensive — events from a fake/mocked source may omit args.
            const a = ev.args || {};
            // Governor proposalIds are uint256 — stringify to avoid bigint
            // serialization issues across the store/dispatcher boundary.
            const proposalId = String(a.proposalId);
            const description = String(a.description || '');
            const title = extractTitle(description);

            // Upsert so we have a row to attach alerts_sent to. last_known_state
            // is initialized to 0 (Pending); Task 11 refreshes it via .state().
            await this.store.upsertOnchainProposal({
                chain: target.chain,
                governor: target.address,
                proposal_id: proposalId,
                description,
                proposer: String(a.proposer || ''),
                vote_start: Number(a.voteStart || 0n),
                vote_end: Number(a.voteEnd || 0n),
                last_known_state: 0
            });

            // markAlertSent is atomic (BEGIN IMMEDIATE) and returns true ONLY
            // on first-write. Dispatch only if we won that race.
            if (await this.store.markAlertSent(target.chain, target.address, proposalId, 'new')) {
                const payload = buildPayload({
                    alert: 'new',
                    target,
                    proposal: {
                        proposal_id: proposalId,
                        title,
                        proposer: String(a.proposer || ''),
                        vote_end: Number(a.voteEnd || 0n),
                        description
                    }
                });
                try {
                    await this.dispatcher.send(target, payload);
                    this.metrics.increment('alertsSent');
                } catch (err) {
                    // Dispatch errors are already recorded by the dispatcher's
                    // own metrics. Log once here so a transient telegram outage
                    // does not abort the rest of the loop.
                    this.logger.error(`OnchainMonitor: dispatch failed for ${target.name}#${proposalId}:`, err.message);
                }
            }
        }

        // Always advance even when no events fired — empty ranges should not
        // be re-scanned on the next tick.
        await this.store.setLastSeenBlock(target.chain, target.address, toBlock);
    }

    /**
     * Walk the set of currently-active proposals for one target and run the
     * per-proposal state check. We isolate failures per-proposal so a single
     * mis-behaving row (e.g. governor returning a revert for a stale id) cannot
     * starve the rest of the lineup.
     *
     * @param {Object} target   - Validated target row (chain/address/etc).
     * @param {Object} governor - Contract handle exposing state(proposalId).
     */
    async _checkTrackedProposals(target, governor) {
        // listActiveOnchainProposals filters out FINAL_STATES (Canceled/Defeated/
        // Expired/Executed) so terminal rows we've already alerted on never come
        // back here.
        const active = await this.store.listActiveOnchainProposals(target.chain, target.address);
        for (const row of active) {
            try { await this._checkOne(target, governor, row); }
            catch (err) {
                // Log and continue: one proposal's state() failure must not abort
                // the rest of the active set.
                this.logger.error(`OnchainMonitor: state check failed for ${target.name}#${row.proposal_id}:`, err.message);
            }
        }
    }

    /**
     * Refresh on-chain state for a single proposal row and fire any alerts
     * triggered by the transition.
     *
     * Order of operations:
     *   1. Call governor.state(proposalId) (wrapped in retry/rotation).
     *   2. If the state changed since last_known_state:
     *        a. Persist the new state.
     *        b. On Pending(0) -> Active(1), fire 'started'.
     *        c. If the new state is final (Canceled/Defeated/Expired/Executed),
     *           fire the corresponding named alert (or generic 'ended'), then
     *           return — we don't want to also emit a time-based ending alert
     *           on the same iteration.
     *   3. Otherwise, if we're still Active and vote_end is set, evaluate the
     *      ENDING_ALERTS thresholds and dispatch each one whose seconds-left
     *      threshold has been crossed. markAlertSent dedupes so the same
     *      threshold cannot fire twice across ticks.
     *
     * @param {Object} target   - Validated target row.
     * @param {Object} governor - Contract handle exposing state(proposalId).
     * @param {Object} row      - Current onchain_proposals DB row.
     */
    async _checkOne(target, governor, row) {
        const proposalId = row.proposal_id;
        // Number() coerces the Solidity uint8 (BigInt or number) to a JS number
        // so the comparisons below behave consistently.
        const currentState = Number(
            await this._withRetry(
                () => governor.state(proposalId),
                target.chain,
                `state(${proposalId})`
            )
        );

        // --- State-transition branch ------------------------------------------
        if (currentState !== row.last_known_state) {
            // Persist the new state before firing alerts so an alert-side failure
            // does not leave the DB stuck at the old value (which would cause us
            // to re-fire on the next tick).
            await this.store.updateOnchainState(target.chain, target.address, proposalId, currentState);

            // Specific Pending -> Active transition: voting just opened.
            if (currentState === 1 && row.last_known_state === 0) {
                await this._fireAlert(target, row, 'started', { stateName: 'Active' });
            }

            // Fire the named state alert for any state in STATE_ALERT_IDS
            // (succeeded, queued, executed, defeated). These can fire whether or
            // not the state is terminal — Succeeded and Queued explicitly are
            // not terminal but still warrant an alert per constants.js.
            const namedAlertId = STATE_ALERT_IDS[currentState];
            if (namedAlertId) {
                const stateName = PROPOSAL_STATES[currentState]
                    ? PROPOSAL_STATES[currentState].name
                    : 'Ended';
                await this._fireAlert(target, row, namedAlertId, { stateName });
            }

            // For terminal states not in STATE_ALERT_IDS (Canceled, Expired),
            // fire a generic 'ended' alert. Then return early — no more ending
            // alerts after a terminal state.
            if (FINAL_STATES.has(currentState)) {
                if (!namedAlertId) {
                    const stateName = PROPOSAL_STATES[currentState]
                        ? PROPOSAL_STATES[currentState].name
                        : 'Ended';
                    await this._fireAlert(target, row, 'ended', { stateName });
                }
                return;
            }
        }

        // --- Time-based ending alerts branch ----------------------------------
        // Only relevant for Active proposals with a known voteEnd. left<=0 means
        // voting is effectively over (state change will fire on the next tick).
        if (currentState === 1 && row.vote_end) {
            const now = Math.floor(Date.now() / 1000);
            const left = row.vote_end - now;
            if (left > 0) {
                // ENDING_ALERTS is ordered 1d -> 1h. We iterate every threshold
                // whose remaining-seconds budget has been crossed; markAlertSent
                // dedupes so each id fires at most once per proposal.
                for (const a of ENDING_ALERTS) {
                    if (left <= a.sec) {
                        await this._fireAlert(target, row, a.id);
                    }
                }
            }
        }
    }

    /**
     * Dispatch a single alert with markAlertSent-based deduplication.
     *
     * markAlertSent is atomic (BEGIN IMMEDIATE) and returns true ONLY on first
     * write — so this method is safe to call from multiple code paths in the
     * same tick; only the first call will actually send.
     *
     * Errors thrown by the dispatcher are caught and logged: a transient
     * Telegram outage must not break the rest of the active-proposal loop.
     *
     * @param {Object} target  - Validated target row.
     * @param {Object} row     - Current onchain_proposals DB row (used for payload).
     * @param {string} alertId - One of: 'started' | '1d' | '1h' | 'ended' |
     *                           'succeeded' | 'queued' | 'executed' | 'defeated'.
     * @param {Object} [extra] - Optional extras forwarded to buildPayload
     *                           (currently just { stateName }).
     */
    async _fireAlert(target, row, alertId, extra = {}) {
        // Dedupe before we do any work: if the alert was already sent this
        // returns false and we short-circuit.
        if (!(await this.store.markAlertSent(target.chain, target.address, row.proposal_id, alertId))) return;
        const payload = buildPayload({
            alert: alertId,
            target,
            proposal: {
                proposal_id: row.proposal_id,
                title: extractTitle(row.description || ''),
                proposer: row.proposer,
                vote_end: row.vote_end,
                description: row.description
            },
            stateName: extra.stateName
        });
        try {
            await this.dispatcher.send(target, payload);
            this.metrics.increment('alertsSent');
        } catch (err) {
            // Log + continue. Metrics are already incremented by the dispatcher
            // for delivery-side failures; we don't double-count here.
            this.logger.error(`OnchainMonitor: dispatch failed for ${target.name}#${row.proposal_id} ${alertId}:`, err.message);
        }
    }

    /**
     * Retry an RPC operation with exponential backoff (1s → 2s → 4s, capped at 8s).
     *
     * Behaviour:
     *   - Up to 3 attempts total.
     *   - Non-retryable errors throw immediately on the first encounter.
     *   - Retryable errors trigger providerManager.markUnhealthy(chain) so the
     *     next attempt uses a different RPC URL via ChainRotator.
     *   - If all attempts are exhausted, the last error is re-thrown so the
     *     caller (tick → allSettled) can isolate it.
     *
     * @param {Function} op       - Async thunk performing the RPC call.
     * @param {string}   chain    - Chain key (e.g. 'ethereum') for provider rotation.
     * @param {string}   opName   - Human-readable label used in warn logs.
     */
    async _withRetry(op, chain, opName) {
        const maxAttempts = 3;
        let delay = 1000;
        let lastErr;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try { return await op(); }
            catch (err) {
                lastErr = err;
                // Bail out on terminal errors (bad ABI, contract revert, etc.) —
                // retrying these would just spin and mask the real problem.
                if (!isRetryableError(err)) throw err;
                this.logger.warn(`OnchainMonitor: ${opName} attempt ${attempt}/${maxAttempts} failed on ${chain}:`, err.message);
                if (attempt < maxAttempts) {
                    // Rotate to the next RPC fallback; cooldown is enforced by ProviderManager.
                    this.providerManager.markUnhealthy(chain);
                    await new Promise(r => setTimeout(r, delay));
                    // Exponential backoff with an 8s cap.
                    delay = Math.min(delay * 2, 8000);
                }
            }
        }
        // Out of attempts on a retryable error — surface the last failure.
        throw lastErr;
    }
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
    FINAL_STATES,
    OnchainMonitor
};
