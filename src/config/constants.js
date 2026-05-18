// OpenZeppelin Governor ProposalState enum mapping
// Maps numeric state values to human-readable names and emoji indicators
const PROPOSAL_STATES = {
    0: { name: 'Pending', emoji: '⏳', terminal: false },
    1: { name: 'Active', emoji: '🗳️', terminal: false },
    2: { name: 'Canceled', emoji: '🚫', terminal: true },
    3: { name: 'Defeated', emoji: '❌', terminal: true },
    4: { name: 'Succeeded', emoji: '✅', terminal: false },  // NOT terminal - goes to Queued then Executed
    5: { name: 'Queued', emoji: '📋', terminal: false },     // NOT terminal - waiting for execution
    6: { name: 'Expired', emoji: '⌛', terminal: true },
    7: { name: 'Executed', emoji: '🎉', terminal: true }
};

// State alert IDs for tracking which state alerts have been sent
// We alert on: Succeeded (vote passes), Queued (in timelock), Executed (runs on-chain), Defeated (vote fails)
const STATE_ALERT_IDS = {
    3: 'defeated',
    4: 'succeeded',
    5: 'queued',
    7: 'executed'
};

// States that indicate proposal lifecycle is complete (no more alerts needed)
// Succeeded/Queued are NOT final - we still need to alert when Executed
const FINAL_STATES = new Set([2, 3, 6, 7]); // Canceled, Defeated, Expired, Executed

module.exports = {
    PROPOSAL_STATES,
    STATE_ALERT_IDS,
    FINAL_STATES
};
