const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3');

const DDL_STATEMENTS = [
    "PRAGMA journal_mode = WAL",
    "PRAGMA synchronous = NORMAL",
    "PRAGMA busy_timeout = 5000",
    `CREATE TABLE IF NOT EXISTS onchain_proposals (
        chain            TEXT NOT NULL,
        governor         TEXT NOT NULL,
        proposal_id      TEXT NOT NULL,
        description      TEXT,
        proposer         TEXT,
        vote_start       INTEGER,
        vote_end         INTEGER,
        last_known_state INTEGER,
        alerts_sent      TEXT NOT NULL DEFAULT '[]',
        created_at       INTEGER NOT NULL DEFAULT (strftime('%s','now')),
        updated_at       INTEGER NOT NULL DEFAULT (strftime('%s','now')),
        PRIMARY KEY (chain, governor, proposal_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_onchain_proposals_gov
        ON onchain_proposals(chain, governor)`,
    `CREATE TABLE IF NOT EXISTS last_seen_blocks (
        chain        TEXT NOT NULL,
        governor     TEXT NOT NULL,
        block_number INTEGER NOT NULL,
        updated_at   INTEGER NOT NULL DEFAULT (strftime('%s','now')),
        PRIMARY KEY (chain, governor)
    )`
];

// OZ Governor terminal states (Canceled, Defeated, Expired, Executed)
const TERMINAL_STATES = [2, 3, 6, 7];

class Store {
    constructor(dbPath = './data/state.db') {
        this.dbPath = dbPath;
        this.db = null;
    }

    async init() {
        if (this.dbPath !== ':memory:') {
            const dir = path.dirname(this.dbPath);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        }
        this.db = new sqlite3.Database(this.dbPath);
        await this._runMany(DDL_STATEMENTS);
    }

    _runMany(statements) {
        return new Promise((resolve, reject) => {
            this.db.serialize(() => {
                let pending = statements.length;
                let failed = false;
                for (const sql of statements) {
                    this.db.run(sql, (err) => {
                        if (failed) return;
                        if (err) { failed = true; return reject(err); }
                        if (--pending === 0) resolve();
                    });
                }
            });
        });
    }

    _run(sql, params = []) {
        return new Promise((resolve, reject) => {
            this.db.run(sql, params, function (err) {
                if (err) reject(err);
                else resolve({ changes: this.changes, lastID: this.lastID });
            });
        });
    }
    _get(sql, params = []) {
        return new Promise((resolve, reject) => {
            this.db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
        });
    }
    _all(sql, params = []) {
        return new Promise((resolve, reject) => {
            this.db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
        });
    }

    async getOnchainProposal(chain, governor, proposalId) {
        return this._get(
            `SELECT * FROM onchain_proposals
             WHERE chain = ? AND governor = ? AND proposal_id = ?`,
            [chain, governor, proposalId]
        );
    }

    async upsertOnchainProposal({ chain, governor, proposal_id, description, proposer, vote_start, vote_end, last_known_state }) {
        await this._run(
            `INSERT INTO onchain_proposals
             (chain, governor, proposal_id, description, proposer, vote_start, vote_end, last_known_state)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(chain, governor, proposal_id) DO UPDATE SET
                 description = excluded.description,
                 proposer = excluded.proposer,
                 vote_start = excluded.vote_start,
                 vote_end = excluded.vote_end,
                 last_known_state = excluded.last_known_state,
                 updated_at = strftime('%s','now')`,
            [chain, governor, proposal_id, description, proposer, vote_start, vote_end, last_known_state]
        );
    }

    async updateOnchainState(chain, governor, proposalId, state) {
        await this._run(
            `UPDATE onchain_proposals
             SET last_known_state = ?, updated_at = strftime('%s','now')
             WHERE chain = ? AND governor = ? AND proposal_id = ?`,
            [state, chain, governor, proposalId]
        );
    }

    /**
     * Atomically add alertId to alerts_sent JSON array.
     * Returns true if newly added, false if already present.
     * Implemented as read-modify-write inside a transaction.
     */
    async markAlertSent(chain, governor, proposalId, alertId) {
        await this._run('BEGIN IMMEDIATE');
        try {
            const row = await this._get(
                `SELECT alerts_sent FROM onchain_proposals
                 WHERE chain = ? AND governor = ? AND proposal_id = ?`,
                [chain, governor, proposalId]
            );
            if (!row) {
                await this._run('ROLLBACK');
                return false;
            }
            const list = JSON.parse(row.alerts_sent || '[]');
            if (list.includes(alertId)) {
                await this._run('ROLLBACK');
                return false;
            }
            list.push(alertId);
            await this._run(
                `UPDATE onchain_proposals
                 SET alerts_sent = ?, updated_at = strftime('%s','now')
                 WHERE chain = ? AND governor = ? AND proposal_id = ?`,
                [JSON.stringify(list), chain, governor, proposalId]
            );
            await this._run('COMMIT');
            return true;
        } catch (err) {
            await this._run('ROLLBACK').catch(() => {});
            throw err;
        }
    }

    async listActiveOnchainProposals(chain = null, governor = null) {
        const where = [];
        const params = [];
        where.push(`last_known_state NOT IN (${TERMINAL_STATES.join(',')})`);
        if (chain) { where.push('chain = ?'); params.push(chain); }
        if (governor) { where.push('governor = ?'); params.push(governor); }
        return this._all(
            `SELECT * FROM onchain_proposals WHERE ${where.join(' AND ')}`,
            params
        );
    }

    async getLastSeenBlock(chain, governor) {
        const row = await this._get(
            `SELECT block_number FROM last_seen_blocks WHERE chain = ? AND governor = ?`,
            [chain, governor]
        );
        return row ? row.block_number : null;
    }

    async setLastSeenBlock(chain, governor, blockNumber) {
        await this._run(
            `INSERT INTO last_seen_blocks (chain, governor, block_number)
             VALUES (?, ?, ?)
             ON CONFLICT(chain, governor) DO UPDATE SET
                 block_number = excluded.block_number,
                 updated_at = strftime('%s','now')`,
            [chain, governor, blockNumber]
        );
    }

    async prune(retentionDays = 90) {
        const cutoff = Math.floor(Date.now() / 1000) - retentionDays * 86400;
        const res = await this._run(
            `DELETE FROM onchain_proposals
             WHERE last_known_state IN (${TERMINAL_STATES.join(',')})
               AND updated_at < ?`,
            [cutoff]
        );
        return res.changes;
    }

    close() {
        return new Promise((resolve, reject) => {
            if (!this.db) return resolve();
            this.db.close((err) => (err ? reject(err) : resolve()));
        });
    }
}

module.exports = Store;
