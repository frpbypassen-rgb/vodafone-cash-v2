'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');
const Tenant = require('../models/Tenant');
const { assertSandboxDatabase } = require('../utils/sandboxDatabase');
const initializeMerchantSandbox = require('./initializeMerchantSandbox');

let sandboxConnectionPromise = null;

const clean = (value) => String(value || '').trim();
const normalizeOrigin = (value) => clean(value).replace(/\/+$/, '');

const sandboxConfiguration = () => {
    const mongoUri = clean(process.env.SANDBOX_MONGO_URI);
    const apiOrigin = normalizeOrigin(process.env.SANDBOX_API_URL);
    const productionUri = clean(process.env.MONGO_URI);

    if (!mongoUri || !apiOrigin) {
        const error = new Error('SANDBOX_NOT_CONFIGURED');
        error.code = 'SANDBOX_NOT_CONFIGURED';
        throw error;
    }
    let endpoint;
    try { endpoint = new URL(apiOrigin); } catch { /* handled below */ }
    const localHttp = endpoint?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
    const mainOrigins = [process.env.PUBLIC_APP_URL, process.env.APP_URL].filter(Boolean).map(value => {
        try { return new URL(value).origin; } catch { return null; }
    });
    if (!endpoint || (endpoint.protocol !== 'https:' && !localHttp) ||
        endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash ||
        ['ahrampay.com', 'www.ahrampay.com'].includes(endpoint.hostname.replace(/\.$/, '')) ||
        mainOrigins.includes(endpoint.origin)) {
        const error = new Error('SANDBOX_API_URL_INVALID');
        error.code = 'SANDBOX_API_URL_INVALID';
        throw error;
    }
    assertSandboxDatabase(mongoUri, productionUri);

    const balance = Number(process.env.SANDBOX_DEFAULT_MERCHANT_BALANCE);
    return {
        mongoUri,
        apiOrigin,
        tenantSlug: clean(process.env.SANDBOX_TENANT_SLUG || 'ahram-sandbox').toLowerCase(),
        defaultBalance: Number.isFinite(balance) && balance >= 0 ? balance : 50000
    };
};

const getSandboxModels = async (mongoUri) => {
    if (!sandboxConnectionPromise) {
        sandboxConnectionPromise = mongoose.createConnection(mongoUri, {
            serverSelectionTimeoutMS: 7000,
            maxPoolSize: 5
        }).asPromise().then(async (connection) => {
            try {
                await initializeMerchantSandbox(connection, mongoUri);
                return {
                    connection,
                    ClientCompany: connection.models.ClientCompany,
                    Tenant: connection.model('Tenant', Tenant.schema)
                };
            } catch (error) {
                await connection.close();
                throw error;
            }
        }).catch((error) => {
            sandboxConnectionPromise = null;
            const unavailable = new Error('SANDBOX_DATABASE_UNREACHABLE');
            unavailable.code = 'SANDBOX_DATABASE_UNREACHABLE';
            unavailable.cause = error;
            throw unavailable;
        });
    }
    return sandboxConnectionPromise;
};

const sourceReference = (account, accountType) => `${accountType}:${String(account._id)}`;

const createSandboxKey = () => crypto.randomBytes(32).toString('hex');

const provisionSandboxMerchant = async ({ account, accountType }) => {
    if (!account || !account._id || !['company', 'agent'].includes(accountType)) {
        throw new Error('SANDBOX_ACCOUNT_INVALID');
    }

    const config = sandboxConfiguration();
    const { ClientCompany: SandboxCompany, Tenant: SandboxTenant } = await getSandboxModels(config.mongoUri);
    const sourceId = String(account._id);
    const sourceKey = sourceReference(account, accountType);

    const tenant = await SandboxTenant.findOneAndUpdate(
        { slug: config.tenantSlug },
        {
            $set: {
                name: 'Al-Ahram Pay Sandbox',
                status: 'active',
                'features.enableExternalAPI': true,
                'features.enableTelegramBots': false,
                'features.enableMobileAPI': false
            }
        },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );

    let merchant = await SandboxCompany.findOne({
        'sandboxSource.reference': sourceKey,
        tenantId: tenant._id
    });

    if (!merchant) {
        merchant = new SandboxCompany({
            tenantId: tenant._id,
            name: `Sandbox - ${accountType} ${sourceId.slice(-8)}`,
            accountCode: `SBX${sourceId.toUpperCase()}`,
            balance: config.defaultBalance,
            tier: Number(account.tier) || 3,
            status: 'active',
            token: createSandboxKey(),
            integrationAccess: { apiEnabled: true, webhooksEnabled: false },
            sandboxSource: {
                reference: sourceKey,
                productionAccountId: sourceId,
                productionAccountType: accountType
            },
            businessProfile: {
                contactName: 'Sandbox Integration Contact',
                registrationNumber: `SANDBOX-${sourceId.slice(-8).toUpperCase()}`
            }
        });
        try {
            await merchant.save();
        } catch (error) {
            if (error?.code !== 11000) throw error;
            merchant = await SandboxCompany.findOne({
                'sandboxSource.reference': sourceKey,
                tenantId: tenant._id
            });
            if (!merchant) throw error;
        }
    }

    // This administrative action grants only the isolated sandbox account.
    if (!merchant.integrationAccess?.apiEnabled) {
        merchant.set('integrationAccess.apiEnabled', true);
        await merchant.save();
    }
    return {
        apiKey: merchant.token,
        apiOrigin: config.apiOrigin,
        account: merchant.toObject()
    };
};

module.exports = {
    provisionSandboxMerchant,
    sandboxConfiguration
};
