module.exports = {
    apps: [{
        name: 'dtf-governance-bot',
        script: 'src/index.js',
        cwd: __dirname,
        watch: false,
        autorestart: true,
        max_memory_restart: '300M',
        env: { NODE_ENV: 'production' },
        error_file: 'logs/error.log',
        out_file: 'logs/out.log',
        time: true
    }]
};
