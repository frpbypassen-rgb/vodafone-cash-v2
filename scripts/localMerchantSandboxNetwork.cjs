'use strict';

// Preloaded only by the local sandbox's two child processes.
// The merchant HTTP server accepts inbound requests; its only TCP client is MongoDB.
const net = require('node:net');
const database = new URL(process.env.MONGO_URI);
if (process.env.NODE_ENV !== 'staging' || database.hostname !== '127.0.0.1' ||
    database.pathname !== '/ahram_pay_sandbox' || !database.port) throw Error('Unexpected local sandbox database');

const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = typeof first === 'object' ? first.host : args[1];
    const port = typeof first === 'object' ? first.port : first;
    if (host !== database.hostname || Number(port) !== Number(database.port)) {
        throw Error('Local merchant sandbox refused an outbound socket');
    }
    return originalConnect.apply(this, args);
};
