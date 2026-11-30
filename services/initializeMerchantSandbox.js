'use strict';

const { assertSandboxDatabase } = require('../utils/sandboxDatabase');

// Build the financial indexes on the explicitly selected sandbox connection.
// A newly provisioned merchant can use Idempotency-Key on its first request.
module.exports = async function initializeMerchantSandbox(connection, uri) {
    assertSandboxDatabase(uri);
    if (connection.name !== 'ahram_pay_sandbox' ||
        !(await connection.db.admin().command({ hello: 1 })).setName) {
        throw Error('Sandbox requires the dedicated database on a MongoDB replica set.');
    }
    const schemas = [require('../models/ClientCompany'), require('../models/Transaction'),
        require('../models/Ledger'), require('../models/Counter')];
    await Promise.all(schemas.map(source => {
        const model = connection.models[source.modelName] || connection.model(source.modelName, source.schema);
        return model.createIndexes();
    }));
};
