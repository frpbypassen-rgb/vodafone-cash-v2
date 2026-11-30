'use strict';

const { MongoClient } = require('mongoose').mongo;

// Parse connection options without opening a connection or logging the URI.
function hosts(options) {
    if (options.srvHost) return [options.srvHost.toLowerCase()];
    return options.hosts.map(({ host, port }) => {
        const name = ['localhost', '::1', '127.0.0.1'].includes(host) ? 'loopback' : host;
        return name + ':' + port;
    });
}

function assertSandboxDatabase(uri, mainUri) {
    try {
        const target = new MongoClient(uri).options;
        if (target.dbName === 'ahram_pay_sandbox') {
            if (!mainUri) return;
            const main = new MongoClient(mainUri).options;
            if (!hosts(target).some(host => hosts(main).includes(host))) return;
        }
    } catch {
        // Do not include connection strings or driver errors in diagnostics.
    }
    throw Object.assign(new Error('SANDBOX_DATABASE_UNSAFE'), { code: 'SANDBOX_DATABASE_UNSAFE' });
}

module.exports = { assertSandboxDatabase };
