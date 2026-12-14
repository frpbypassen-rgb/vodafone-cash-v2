'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const dotenv = require('dotenv');

const root = path.resolve(__dirname, '..');
const bind = '127.0.0.1';
const port = Number(process.argv[2] || 4587);
let replica;
let application;
let stopping = false;

async function stop(code) {
    if (stopping) return;
    stopping = true;
    if (application && application.exitCode === null && application.signalCode === null) {
        const exited = new Promise(resolve => application.once('exit', resolve));
        application.kill();
        await exited;
    }
    try { if (replica) await replica.stop(); }
    finally { process.exitCode = code; }
}

async function main() {
    if (!Number.isInteger(port) || port < 4000 || port > 65535) throw Error('Choose a local port from 4000 to 65535.');
    await new Promise((resolve, reject) => {
        const probe = net.createServer().once('error', reject);
        probe.listen(port, bind, () => probe.close(resolve));
    });
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'AhramMerchantSandbox-'));
    const base = 'http://' + bind + ':' + port;
    const env = {};
    for (const [key, value] of Object.entries(process.env)) {
        if (/^(path|systemroot|windir|comspec|pathext|temp|tmp|userprofile|home|localappdata|appdata|programfiles)$/i.test(key)) env[key] = value;
    }
    Object.assign(env, dotenv.parse(fs.readFileSync(path.join(root, '.env.staging.example'))), {
        PORT: String(port), HTTP_BIND_HOST: bind, ALLOWED_ORIGINS: base, PUBLIC_APP_URL: base,
        DOTENV_CONFIG_PATH: path.join(folder, 'sandbox.env'), SECURE_COOKIE: 'false', TRUST_PROXY_HTTPS: 'false',
        TS_NODE_PROJECT: path.join(root, 'tsconfig.json'),
        KENAN_AUTO_FOLLOWUP_ENABLED: 'false', ZAYN_AUTO_FOLLOWUP_ENABLED: 'false', API_PENDING_MONITOR_ENABLED: 'false'
    });
    for (const key of ['JWT_SECRET','JWT_REFRESH_SECRET','SESSION_SECRET','OTP_SECRET','TENANT_ROUTING_SECRET']) {
        env[key] = crypto.randomBytes(48).toString('hex');
    }
    fs.writeFileSync(env.DOTENV_CONFIG_PATH, '# Local sandbox\n', { mode: 0o600 });
    replica = await MongoMemoryReplSet.create({
        binary: { version: '7.0.24' },
        instanceOpts: [{ launchTimeout: 60000 }],
        replSet: { name: 'rsSandbox', count: 1, ip: bind, storageEngine: 'wiredTiger' }
    });
    env.MONGO_URI = replica.getUri('ahram_pay_sandbox');
    const preload = ['--require', path.join(__dirname, 'localMerchantSandboxNetwork.cjs')];
    const options = { cwd: folder, env, windowsHide: true };
    const seed = await promisify(execFile)(process.execPath, [...preload, path.join(__dirname, 'seedStagingMerchant.js'), '--name', 'Local Sandbox'], options);
    const key = /^API key: (\S+)\s*$/m.exec(seed.stdout)?.[1];
    if (!key) throw Error('The sandbox merchant key was not issued.');
    const log = fs.openSync(path.join(folder, 'app.log'), 'a', 0o600);
    try {
        application = spawn(process.execPath, [...preload, path.join(root, 'app.js')], { ...options, stdio: ['ignore', log, log] });
    } finally { fs.closeSync(log); }
    application.once('error', err => { console.error(err.message); void stop(1); });
    application.once('exit', code => { void stop(code ?? 1); });
    console.log('LOCAL_SANDBOX_FOLDER=' + folder);
    for (let attempt = 0; attempt < 180; attempt++) {
        if (stopping) throw Error('App stopped during startup. See app.log inside ' + folder);
        const ready = await fetch(base + '/health/ready', { redirect: 'error', signal: AbortSignal.timeout(2000) })
            .then(r => r.ok ? r.json() : null).catch(() => null);
        if (ready?.pid === application.pid && ready?.startupReady === true) {
            const filename = path.join(folder, 'local.postman_environment.json');
            fs.writeFileSync(filename, JSON.stringify({
                id: crypto.randomUUID(), name: 'Ahram Pay | Local Sandbox', _postman_variable_scope: 'environment',
                values: [
                    { key: 'baseUrl', value: base + '/api/v1/merchant', enabled: true, type: 'default' },
                    { key: 'apiKey', value: key, enabled: true, type: 'secret' }
                ]
            }, null, 2), { mode: 0o600, flag: 'wx' });
            console.log('LOCAL_SANDBOX_READY=' + base);
            console.log('POSTMAN_ENVIRONMENT=' + filename);
            return;
        }
        await delay(500);
    }
    throw Error('Local sandbox readiness timed out. See ' + folder);
}

process.once('SIGINT', () => { void stop(0); });
process.once('SIGTERM', () => { void stop(0); });
main().catch(async err => {
    console.error(err.stderr || err.message);
    await stop(1);
});
