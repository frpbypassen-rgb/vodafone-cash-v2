'use strict';

const request = require('supertest');
const express = require('express');
jest.mock('../middlewares/tenantResolver', () => ({ tenantMode: () => 'single' }));

jest.mock('../models/ClientBot', () => ({ findOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../models/User', () => ({ findOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../models/Settings', () => ({ findOne: jest.fn() }));
jest.mock('../models/Counter', () => ({ findOneAndUpdate: jest.fn() }));
jest.mock('../models/Transaction', () => ({ create: jest.fn(), findOne: jest.fn() }));
jest.mock('../models/Ledger', () => jest.fn().mockImplementation(function Ledger(data) {
    Object.assign(this, data);
    this.save = jest.fn().mockResolvedValue(this);
}));
jest.mock('../services/autoRouteService', () => ({
    resolveAutoRouteExecutor: jest.fn(),
    applyAutoRouteFields: jest.fn(),
    enqueueAutoRouteIfNeeded: jest.fn()
}));
jest.mock('../services/transferCooldownService', () => ({
    acquireTransferCooldown: jest.fn(),
    releaseTransferCooldown: jest.fn()
}));
jest.mock('mongoose', () => ({ startSession: jest.fn() }));

const ClientBot = require('../models/ClientBot');
const User = require('../models/User');
const Settings = require('../models/Settings');
const Counter = require('../models/Counter');
const Transaction = require('../models/Transaction');
const Ledger = require('../models/Ledger');
const mongoose = require('mongoose');
const {
    resolveAutoRouteExecutor,
    applyAutoRouteFields,
    enqueueAutoRouteIfNeeded
} = require('../services/autoRouteService');
const { acquireTransferCooldown, releaseTransferCooldown } = require('../services/transferCooldownService');
const merchantApi = require('../routes/merchantApi');

const transactionSession = () => {
    const session={startTransaction:jest.fn(),commitTransaction:jest.fn(),abortTransaction:jest.fn(),endSession:jest.fn()};
    session.withTransaction=jest.fn(async callback=>{
        session.startTransaction();
        try {const result=await callback(session);await session.commitTransaction();return result;}
        catch(error){await session.abortTransaction();throw error;}
    });
    return session;
};
const leanResult = (value) => ({ lean: jest.fn().mockResolvedValue(value) });
const sessionLeanResult = (value) => ({
    session: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(value)
});
const selectLeanResult = (value) => ({
    select: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(value)
});

describe('Merchant API agent authentication', () => {
    let app;

    beforeEach(() => {
        jest.clearAllMocks();
        app = express();
        app.use(express.json());
        app.use('/api/v1/merchant', merchantApi);
        acquireTransferCooldown.mockResolvedValue({
            lock: {},
            guardFields: {
                requestOwnerKey: 'wallet:User:66a112233445566778899002',
                canonicalServiceKey: 'vodafone',
                canonicalRecipient: '01012345678'
            }
        });
        releaseTransferCooldown.mockResolvedValue(undefined);
        enqueueAutoRouteIfNeeded.mockResolvedValue(undefined);
    });

    test('expires a delayed transaction callback before any financial write', async () => {
        const clock = jest.spyOn(require('node:perf_hooks').performance, 'now').mockReturnValue(0);
        try {
            ClientBot.findOne.mockReturnValue(leanResult(null));
            User.findOne.mockReturnValue(leanResult({
                _id: '66a112233445566778899002', role: 'agent', status: 'active', balance: 1000
            }));
            const session = transactionSession();
            session.withTransaction.mockImplementation(async callback => {
                clock.mockReturnValue(16000);
                return callback(session);
            });
            mongoose.startSession.mockResolvedValue(session);
            const response = await request(app).post('/api/v1/merchant/transfer')
                .set('x-api-key', 'agent-private-api-key')
                .send({ target_number: '01012345678', amount: 1000, transfer_type: 'vodafone' });
            expect(response.status).toBe(503);
            expect(response.body.code).toBe('TRANSFER_BUSY');
            expect(response.headers['retry-after']).toBe('2');
            expect(Settings.findOne).not.toHaveBeenCalled();
            expect(User.findOneAndUpdate).not.toHaveBeenCalled();
            expect(Transaction.create).not.toHaveBeenCalled();
            expect(session.endSession).toHaveBeenCalled();
        } finally { clock.mockRestore(); }
    });

    test('accepts an active agent API key for a balance request', async () => {
        ClientBot.findOne.mockReturnValue(leanResult(null));
        User.findOne.mockReturnValue(leanResult({
            _id: '66a112233445566778899002',
            name: 'وكالة الاختبار',
            phone: '0912345678',
            webUsername: 'test-agent@ahram.com',
            role: 'agent',
            status: 'active',
            balance: 850,
            tier: 3,
            creditLimit: 150
        }));
        Settings.findOne.mockReturnValue(leanResult({ rateLevel3: 5.95 }));

        const response = await request(app)
            .get('/api/v1/merchant/balance')
            .set('x-api-key', 'agent-private-api-key');

        expect(response.status).toBe(200);
        expect(response.body).toEqual(expect.objectContaining({ status: 'success' }));
        expect(response.body.data).toEqual(expect.objectContaining({
            merchant_name: 'وكالة الاختبار',
            balance: 850,
            exchange_rate: expect.any(Number)
        }));
        expect(User.findOne).toHaveBeenCalledWith({
            ...require('../utils/merchantIntegrationPolicy').apiKeyQuery('agent-private-api-key', 'apiToken'),
            role: 'agent',
            status: 'active'
        });
    });

    test('rejects requests without an API key before accessing account data', async () => {
        const response = await request(app).get('/api/v1/merchant/balance');

        expect(response.status).toBe(401);
        expect(response.body.status).toBe('failed');
        expect(ClientBot.findOne).not.toHaveBeenCalled();
        expect(User.findOne).not.toHaveBeenCalled();
    });

    test('manual intake closure rejects a new API transfer before any financial write or routing', async () => {
        const session = transactionSession();
        mongoose.startSession.mockResolvedValue(session);
        ClientBot.findOne.mockReturnValue(leanResult(null));
        User.findOne.mockReturnValue(leanResult({ _id: '66a112233445566778899002', role: 'agent', status: 'active', balance: 850 }));
        Settings.findOne.mockReturnValue(sessionLeanResult({ isManualClosed: true, rateLevel3: 5.95 }));
        const response = await request(app).post('/api/v1/merchant/transfer')
            .set('x-api-key', 'agent-private-api-key')
            .send({ target_number: '01012345678', amount: 1000, transfer_type: 'vodafone' });
        expect(response.status).toBe(403);
        expect(response.body.code).toBe('SYSTEM_CLOSED');
        expect(User.findOneAndUpdate).not.toHaveBeenCalled();
        expect(ClientBot.findOneAndUpdate).not.toHaveBeenCalled();
        expect(Transaction.create).not.toHaveBeenCalled();
        expect(Ledger).not.toHaveBeenCalled();
        expect(resolveAutoRouteExecutor).not.toHaveBeenCalled();
        expect(enqueueAutoRouteIfNeeded).not.toHaveBeenCalled();
    });

    test('records an agent API transfer against the agent wallet and ledger', async () => {
        const session = transactionSession();
        const agent = {
            _id: '66a112233445566778899002',
            name: 'وكالة الاختبار',
            phone: '0912345678',
            webUsername: 'test-agent@ahram.com',
            role: 'agent',
            status: 'active',
            balance: 850,
            tier: 3,
            creditLimit: 100
        };

        mongoose.startSession.mockResolvedValue(session);
        ClientBot.findOne.mockReturnValue(leanResult(null));
        User.findOne.mockReturnValue(leanResult(agent));
        Settings.findOne.mockReturnValue(sessionLeanResult({ rateLevel3: 5.95 }));
        User.findOneAndUpdate.mockResolvedValue({ ...agent, balance: 681.933 });
        Counter.findOneAndUpdate.mockResolvedValue({ value: 77 });
        Transaction.create.mockImplementation(async ([transaction]) => [{ ...transaction, _id: 'tx-agent-api-1' }]);
        resolveAutoRouteExecutor.mockResolvedValue(null);

        const response = await request(app)
            .post('/api/v1/merchant/transfer')
            .set('x-api-key', 'agent-private-api-key')
            .send({ target_number: '01012345678', amount: 1000, transfer_type: 'vodafone' });

        expect(response.status).toBe(200);
        expect(response.body.data).toEqual(expect.objectContaining({
            status: 'pending',
            balance: 681.933,
            invoice_number: expect.stringMatching(/^ATT-\d{4}-0077$/)
        }));
        expect(User.findOneAndUpdate).toHaveBeenCalledWith(
            expect.objectContaining({
                _id: agent._id,
                role: 'agent',
                status: 'active',
                balance: { $gte: 68.067 }
            }),
            { $inc: { balance: -168.067 } },
            expect.objectContaining({ returnDocument: 'after', session })
        );
        expect(Transaction.create).toHaveBeenCalledWith(
            [expect.objectContaining({
                userId: agent.phone,
                companyId: undefined,
                companyName: agent.name,
                costLYD: 168.067,
                requestOwnerKey: 'wallet:User:66a112233445566778899002',
                canonicalServiceKey: 'vodafone',
                canonicalRecipient: '01012345678'
            })],
            { session }
        );
        expect(Ledger).toHaveBeenCalledWith(expect.objectContaining({
            entityId: agent._id,
            entityModel: 'User',
            amount: -168.067
        }));
        expect(session.commitTransaction).toHaveBeenCalledTimes(1);
        expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    test('customer wallet debit amount, account, and timing match with switches off and unset', async () => {
        const switchNames = [
            'MERCHANT_WEBHOOK_WORKER_ENABLED',
            'EXTERNAL_API_ENABLED',
            'BULLMQ_WORKERS_ENABLED',
            'FINANCIAL_SCHEDULERS_ENABLED'
        ];
        const saved = {
            NODE_ENV: process.env.NODE_ENV,
            APP_ENV: process.env.APP_ENV,
            ENVIRONMENT: process.env.ENVIRONMENT
        };
        switchNames.forEach((key) => {
            saved[key] = process.env[key];
        });
        const agent = {
            _id: '66a112233445566778899002',
            name: 'وكالة الاختبار',
            phone: '0912345678',
            webUsername: 'test-agent@ahram.com',
            role: 'agent',
            status: 'active',
            balance: 850,
            tier: 3,
            creditLimit: 100
        };
        const postTransfer = async () => {
            const session = transactionSession();
            mongoose.startSession.mockResolvedValue(session);
            ClientBot.findOne.mockReturnValue(leanResult(null));
            User.findOne.mockReturnValue(leanResult(agent));
            Settings.findOne.mockReturnValue(sessionLeanResult({ rateLevel3: 5.95 }));
            User.findOneAndUpdate.mockResolvedValue({ ...agent, balance: 681.933 });
            Counter.findOneAndUpdate.mockResolvedValue({ value: 77 });
            Transaction.create.mockImplementation(async ([transaction]) => [{ ...transaction, _id: 'tx-agent-api-1' }]);
            resolveAutoRouteExecutor.mockResolvedValue(null);
            const response = await request(app)
                .post('/api/v1/merchant/transfer')
                .set('x-api-key', 'agent-private-api-key')
                .send({ target_number: '01012345678', amount: 1000, transfer_type: 'vodafone' });
            return {
                status: response.status,
                balance: response.body.data.balance,
                debitFilter: User.findOneAndUpdate.mock.calls[0][0],
                debitUpdate: User.findOneAndUpdate.mock.calls[0][1],
                ledger: Ledger.mock.calls[0][0],
                debitOrder: User.findOneAndUpdate.mock.invocationCallOrder[0],
                ledgerOrder: Ledger.mock.invocationCallOrder[0],
                createOrder: Transaction.create.mock.invocationCallOrder[0]
            };
        };
        try {
            process.env.NODE_ENV = 'production';
            delete process.env.APP_ENV;
            delete process.env.ENVIRONMENT;
            switchNames.forEach((key) => {
                delete process.env[key];
            });
            const unset = await postTransfer();
            jest.clearAllMocks();
            acquireTransferCooldown.mockResolvedValue({
                lock: {},
                guardFields: {
                    requestOwnerKey: 'wallet:User:66a112233445566778899002',
                    canonicalServiceKey: 'vodafone',
                    canonicalRecipient: '01012345678'
                }
            });
            switchNames.forEach((key) => {
                process.env[key] = 'false';
            });
            const disabled = await postTransfer();

            expect(unset.status).toBe(200);
            expect(disabled.status).toBe(200);
            expect(disabled.balance).toBe(unset.balance);
            expect(disabled.debitFilter).toEqual(unset.debitFilter);
            expect(disabled.debitUpdate).toEqual(unset.debitUpdate);
            expect(disabled.debitUpdate).toEqual({ $inc: { balance: -168.067 } });
            expect(disabled.debitFilter).toEqual(expect.objectContaining({
                _id: agent._id,
                role: 'agent'
            }));
            expect(disabled.ledger).toEqual(expect.objectContaining({
                entityId: unset.ledger.entityId,
                entityModel: 'User',
                amount: unset.ledger.amount,
                type: 'TRANSFER'
            }));
            expect(disabled.ledger.amount).toBe(-168.067);
            expect(disabled.ledger.entityId).toBe(agent._id);
            expect(unset.debitOrder).toBeLessThan(unset.createOrder);
            expect(unset.createOrder).toBeLessThan(unset.ledgerOrder);
            expect(disabled.debitOrder).toBeLessThan(disabled.createOrder);
            expect(disabled.createOrder).toBeLessThan(disabled.ledgerOrder);
        } finally {
            Object.keys(saved).forEach((key) => {
                if (saved[key] === undefined) delete process.env[key];
                else process.env[key] = saved[key];
            });
        }
    });

    test('fails closed before debiting when Mongo transactions are unavailable in production', async () => {
        const originalNodeEnv = process.env.NODE_ENV;
        const originalRequirement = process.env.MONGO_TRANSACTIONS_REQUIRED;
        process.env.NODE_ENV = 'production';
        process.env.MONGO_TRANSACTIONS_REQUIRED = 'true';

        try {
            const agent = {
                _id: '66a112233445566778899002',
                name: 'وكالة الاختبار',
                phone: '0912345678',
                role: 'agent',
                status: 'active',
                balance: 850,
                creditLimit: 0
            };
            mongoose.startSession.mockRejectedValue(
                new Error('Transaction numbers are only allowed on a replica set member or mongos')
            );
            ClientBot.findOne.mockReturnValue(leanResult(null));
            User.findOne.mockReturnValue(leanResult(agent));

            const response = await request(app)
                .post('/api/v1/merchant/transfer')
                .set('x-api-key', 'agent-private-api-key')
                .send({ target_number: '01012345678', amount: 1000, transfer_type: 'vodafone' });

            expect(response.status).toBe(503);
            expect(response.body).toEqual(expect.objectContaining({
                status: 'failed',
                code: 'FINANCIAL_TRANSACTIONS_UNAVAILABLE'
            }));
            expect(User.findOneAndUpdate).not.toHaveBeenCalled();
            expect(Transaction.create).not.toHaveBeenCalled();
        } finally {
            if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = originalNodeEnv;
            if (originalRequirement === undefined) delete process.env.MONGO_TRANSACTIONS_REQUIRED;
            else process.env.MONGO_TRANSACTIONS_REQUIRED = originalRequirement;
        }
    });

    test('returns a cooldown response before debiting an agent merchant', async () => {
        const agent = {
            _id: '66a112233445566778899002',
            name: 'وكالة الاختبار',
            phone: '0912345678',
            role: 'agent',
            status: 'active',
            balance: 850
        };
        const cooldownError = Object.assign(new Error('لا يمكن إعادة تحويل المبلغ نفسه إلى هذا الرقم الآن.'), {
            statusCode: 429,
            code: 'TRANSFER_COOLDOWN_ACTIVE',
            cooldownType: 'same_amount',
            retryAfterSeconds: 180,
            retryAt: '2026-08-09T12:03:00.000Z'
        });

        ClientBot.findOne.mockReturnValue(leanResult(null));
        User.findOne.mockReturnValue(leanResult(agent));
        acquireTransferCooldown.mockRejectedValueOnce(cooldownError);

        const response = await request(app)
            .post('/api/v1/merchant/transfer')
            .set('x-api-key', 'agent-private-api-key')
            .send({ target_number: '01012345678', amount: 1000, transfer_type: 'vodafone' });

        expect(response.status).toBe(429);
        expect(response.body).toMatchObject({
            status: 'failed',
            code: 'TRANSFER_COOLDOWN_ACTIVE',
            cooldown_type: 'same_amount',
            retry_after_seconds: 180,
            retry_at: '2026-08-09T12:03:00.000Z'
        });
        expect(User.findOneAndUpdate).not.toHaveBeenCalled();
        expect(Transaction.create).not.toHaveBeenCalled();
    });

    test('rejects transfer amounts outside the supported 100 to 50000 EGP range before cooldown', async () => {
        const company = {
            _id: '66a112233445566778899003',
            name: 'شركة الربط',
            status: 'active',
            balance: 1000
        };
        ClientBot.findOne.mockReturnValue(leanResult(company));

        const tooSmall = await request(app)
            .post('/api/v1/merchant/transfer')
            .set('x-api-key', 'company-private-api-key')
            .send({ target_number: '01012345678', amount: 99, transfer_type: 'vodafone' });
        const tooLarge = await request(app)
            .post('/api/v1/merchant/transfer')
            .set('x-api-key', 'company-private-api-key')
            .send({ target_number: '01012345678', amount: 50001, transfer_type: 'vodafone' });

        expect(tooSmall.status).toBe(400);
        expect(tooLarge.status).toBe(400);
        expect(tooSmall.body).toMatchObject({ status: 'failed', code: 'AMOUNT_OUT_OF_RANGE' });
        expect(tooLarge.body).toMatchObject({ status: 'failed', code: 'AMOUNT_OUT_OF_RANGE' });
        expect(acquireTransferCooldown).not.toHaveBeenCalled();
        expect(Transaction.create).not.toHaveBeenCalled();
    });

    test.each([
        ['mobile', '01000000000'],
        ['account', '0012345678901234'],
        ['iban', 'EG000000000000000000000000000'],
        ['ipa', 'demo@instapay']
    ])('records the %s bank route and exposes it in the status response', async (method, target) => {
        const session = transactionSession();
        const company = { _id: '66a112233445566778899003', name: 'شركة الاختبار', status: 'active', balance: 1000 };
        mongoose.startSession.mockResolvedValue(session);
        ClientBot.findOne.mockReturnValue(leanResult(company));
        Settings.findOne.mockReturnValue(sessionLeanResult({ rateLevel3: 5.95 }));
        ClientBot.findOneAndUpdate.mockResolvedValue({ ...company, balance: 800 });
        Counter.findOneAndUpdate.mockResolvedValue({ value: 89 });
        Transaction.create.mockImplementation(async ([tx]) => [{ ...tx, _id: 'test-bank-tx' }]);

        const sent = await request(app).post('/api/v1/merchant/transfer/bank/' + method)
            .set('x-api-key', 'company-private-api-key')
            .send({ target_number: target, amount: 1000, bank_code: 'nbe', beneficiary_name: 'مستفيد تجريبي', data_entry_acknowledged: true });
        expect(sent.status).toBe(200);
        expect(sent.body.data).toMatchObject({ bank_method: method, status: 'pending' });
        expect(ClientBot.findOneAndUpdate).toHaveBeenCalledTimes(1);
        expect(Transaction.create).toHaveBeenCalledWith([expect.objectContaining({
            accountNumber: target, accountName: 'مستفيد تجريبي', transferType: 'bank_account',
            serviceDetails: expect.objectContaining({ bankCode: 'nbe', bankMethod: method, dataEntryAcknowledged: true })
        })], { session });
        expect(resolveAutoRouteExecutor).not.toHaveBeenCalled();

        const stored = Transaction.create.mock.calls[0][0][0];
        Transaction.findOne.mockReturnValue(selectLeanResult(stored));
        const status = await request(app).get('/api/v1/merchant/status/' + sent.body.data.invoice_number)
            .set('x-api-key', 'company-private-api-key');
        expect(status.status).toBe(200);
        expect(status.body.data).toMatchObject({ target_number: target, bank_method: method, status: 'pending' });
    });

    test.each([
        ['card', {}, 'BANK_METHOD_UNSUPPORTED'],
        ['mobile', { target_number: '123' }, 'BANK_TRANSFER_INVALID'],
        ['account', { target_number: 123456789 }, 'BANK_TRANSFER_INVALID'],
        ['iban', { target_number: '123456789' }, 'BANK_TRANSFER_INVALID'],
        ['ipa', { target_number: 'wrong@@address' }, 'BANK_TRANSFER_INVALID'],
        ['mobile', { beneficiary_name: 'مستفيد' }, 'BANK_TRANSFER_INVALID'],
        ['mobile', { data_entry_acknowledged: false }, 'BANK_TRANSFER_INVALID'],
        ['mobile', { amount: 499 }, 'BANK_TRANSFER_INVALID'],
        ['mobile', { transfer_type: 'vodafone' }, 'BANK_TRANSFER_TYPE_MISMATCH'],
        ['mobile', { bank_code: '' }, 'BANK_REQUIRED']
    ])('rejects invalid bank route data before any debit (%s, %j)', async (method, changes, code) => {
        ClientBot.findOne.mockReturnValue(leanResult({
            _id: '66a112233445566778899003', status: 'active', balance: 1000
        }));
        const response = await request(app).post('/api/v1/merchant/transfer/bank/' + method)
            .set('x-api-key', 'company-private-api-key')
            .send({ target_number: '01000000000', amount: 1000, bank_code: 'nbe',
                beneficiary_name: 'مستفيد تجريبي', data_entry_acknowledged: true, ...changes });
        expect(response.status).toBe(400);
        expect(response.body.code).toBe(code);
        expect(acquireTransferCooldown).not.toHaveBeenCalled();
        expect(ClientBot.findOneAndUpdate).not.toHaveBeenCalled();
        expect(Transaction.create).not.toHaveBeenCalled();
    });

    test('stores the receipt WhatsApp number and returns the auto-routed executor for a company transfer', async () => {
        const session = transactionSession();
        const company = {
            _id: '66a112233445566778899003',
            name: 'شركة الربط',
            status: 'active',
            balance: 1000,
            tier: 3,
            creditLimit: 0
        };
        const executor = { _id: '66a112233445566778899004', name: 'مجموعة تنفيذ القاهرة' };

        mongoose.startSession.mockResolvedValue(session);
        ClientBot.findOne.mockReturnValue(leanResult(company));
        Settings.findOne.mockReturnValue(sessionLeanResult({ rateLevel3: 5.95 }));
        ClientBot.findOneAndUpdate.mockResolvedValue({ ...company, balance: 831.933 });
        Counter.findOneAndUpdate.mockResolvedValue({ value: 78 });
        resolveAutoRouteExecutor.mockResolvedValue(executor);
        applyAutoRouteFields.mockImplementation((transaction, routedExecutor) => {
            transaction.executorGroupId = routedExecutor._id;
            transaction.executorName = routedExecutor.name;
            transaction.status = 'processing';
        });
        Transaction.create.mockImplementation(async ([transaction]) => [{ ...transaction, _id: 'tx-company-api-1' }]);

        const response = await request(app)
            .post('/api/v1/merchant/transfer')
            .set('x-api-key', 'company-private-api-key')
            .send({
                target_number: '01012345678',
                amount: 1000,
                transfer_type: 'vodafone',
                whatsapp_number: '01108172258'
            });

        expect(response.status).toBe(200);
        expect(response.body.data).toEqual(expect.objectContaining({
            status: 'processing',
            executor_name: 'مجموعة تنفيذ القاهرة',
            executor_number: null,
            executed_numbers: [],
            is_split_execution: false,
            receipt_whatsapp_number: '201108172258'
        }));
        expect(Transaction.create).toHaveBeenCalledWith(
            [expect.objectContaining({
                companyId: company._id,
                serviceDetails: { clientPhone: '201108172258' },
                executorGroupId: executor._id,
                executorName: executor.name
            })],
            { session }
        );
    });

    test('returns executor number and receipt recipient from the company transaction status endpoint', async () => {
        const company = {
            _id: '66a112233445566778899003',
            name: 'شركة الربط',
            status: 'active',
            balance: 1000
        };
        ClientBot.findOne.mockReturnValue(leanResult(company));
        Transaction.findOne.mockReturnValue(selectLeanResult({
            _id: 'tx-company-api-1',
            customId: 'ATT-2609-0078',
            vodafoneNumber: '01012345678',
            amount: 1000,
            exchangeRate: 5.95,
            costLYD: 168.067,
            status: 'completed',
            notes: 'تم التنفيذ بنجاح',
            executorName: 'أحمد المنفذ',
            executorExecutionNumber: '01000000000',
            executorSenderEntries: [
                { phone: '01000000000', amount: 600, proofImage: 'private-proof-1.png' },
                { phone: '01111111111', amount: 400, proofImage: 'private-proof-2.png' }
            ],
            serviceDetails: { clientPhone: '201108172258' }
        }));

        const response = await request(app)
            .get('/api/v1/merchant/status/ATT-2609-0078')
            .set('x-api-key', 'company-private-api-key');

        expect(response.status).toBe(200);
        expect(response.body.data).toEqual(expect.objectContaining({
            reference_id: 'ATT-2609-0078',
            executor_name: 'أحمد المنفذ',
            executor_number: '01000000000',
            is_split_execution: true,
            executed_numbers: [
                { phone_number: '01000000000', amount_egp: 600 },
                { phone_number: '01111111111', amount_egp: 400 }
            ],
            cancellation_reason: null,
            cancellation_number: null,
            cancelled_at: null,
            receipt_whatsapp_number: '201108172258'
        }));
        expect(Transaction.findOne).toHaveBeenCalledWith({
            companyId: company._id,
            customId: 'ATT-2609-0078'
        });
    });

    test('returns the safe cancellation reason for a cancelled company operation', async () => {
        const company = {
            _id: '66a112233445566778899003',
            name: 'شركة الربط',
            status: 'active',
            balance: 1000
        };
        ClientBot.findOne.mockReturnValue(leanResult(company));
        Transaction.findOne.mockReturnValue(selectLeanResult({
            _id: 'tx-company-api-2',
            customId: 'ATT-2609-0079',
            vodafoneNumber: '01012345678',
            amount: 1000,
            status: 'cancelled_by_admin',
            cancellationReason: '[تم إلغاء العملية | المنفذ: أحمد | السبب: رقم المستلم غير صحيح]',
            cancellationNumber: 'CAN-2609-0012',
            cancelledAt: new Date('2026-09-02T10:15:00.000Z'),
            executorExecutionNumber: '01000000000'
        }));

        const response = await request(app)
            .get('/api/v1/merchant/status/ATT-2609-0079')
            .set('x-api-key', 'company-private-api-key');

        expect(response.status).toBe(200);
        expect(response.body.data).toEqual(expect.objectContaining({
            status: 'cancelled_by_admin',
            cancellation_reason: 'رقم المستلم غير صحيح',
            cancellation_number: 'CAN-2609-0012',
            cancelled_at: '2026-09-02T10:15:00.000Z',
            is_split_execution: false,
            executed_numbers: [{ phone_number: '01000000000', amount_egp: 1000 }]
        }));
        expect(response.body.data.cancellation_reason).not.toContain('أحمد');
    });
});
