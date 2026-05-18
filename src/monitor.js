const config = require('./config/config');
const Store = require('./store/Store');
const { loadTargets } = require('./config/targets');
const { PROPOSAL_STATES } = require('./config/constants');
const path = require('node:path');

const ONCE = process.argv.includes('--once');

async function snapshot(store, targets) {
    const out = [];
    for (const t of targets) {
        const active = await store.listActiveOnchainProposals(t.chain, t.address);
        const lastBlock = await store.getLastSeenBlock(t.chain, t.address);
        out.push({
            name: t.name,
            chain: t.chain,
            address: t.address,
            channel: t.channel,
            active: active.length,
            lastBlock,
            activeList: active.slice(0, 5).map(p => ({
                id: p.proposal_id,
                state: PROPOSAL_STATES[p.last_known_state] ? PROPOSAL_STATES[p.last_known_state].name : `(${p.last_known_state})`,
                ends_in_s: p.vote_end ? p.vote_end - Math.floor(Date.now() / 1000) : null
            }))
        });
    }
    return out;
}

function render(snap) {
    const lines = [];
    lines.push('\x1b[2J\x1b[0;0H');
    lines.push('═══════════════════ dtf-governance-bot ═══════════════════');
    lines.push(`time: ${new Date().toISOString()}`);
    lines.push('');
    for (const t of snap) {
        lines.push(`• ${t.name} [${t.chain}] → ${t.channel}`);
        lines.push(`  governor: ${t.address}`);
        lines.push(`  last seen block: ${t.lastBlock ?? '(none yet)'}`);
        lines.push(`  active proposals: ${t.active}`);
        for (const p of t.activeList) {
            const left = p.ends_in_s != null && p.ends_in_s > 0 ? `${Math.floor(p.ends_in_s / 3600)}h left` : '';
            lines.push(`     - #${p.id}  ${p.state}  ${left}`);
        }
        lines.push('');
    }
    return lines.join('\n');
}

async function main() {
    const store = new Store(config.dbPath);
    await store.init();
    const targets = loadTargets(path.resolve(process.cwd(), 'targets.json'));

    if (ONCE) {
        const snap = await snapshot(store, targets);
        console.log(render(snap));
        await store.close();
        return;
    }

    const tick = async () => {
        try {
            const snap = await snapshot(store, targets);
            process.stdout.write(render(snap));
        } catch (err) { console.error('monitor error:', err.message); }
    };
    await tick();
    const handle = setInterval(tick, 5000);

    process.on('SIGINT', async () => {
        clearInterval(handle);
        await store.close();
        process.exit(0);
    });
}

main().catch(err => { console.error(err); process.exit(1); });
