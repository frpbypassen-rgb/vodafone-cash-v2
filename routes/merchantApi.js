const express = require('express');
const router = express.Router();
const eventBus = require('../services/eventBus');
const mongoose = require('mongoose');
const { performance } = require('node:perf_hooks');
const ClientBot = require('../models/ClientBot');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const Settings = require('../models/Settings');
const Ledger = require('../models/Ledger');
const Counter = require('../models/Counter');
const {
    getCompanyServiceRates,
    resolveTransferServiceKey
} = require('../utils/rateHelper');
const {
    resolveAutoRouteExecutor,
    applyAutoRouteFields,
    enqueueAutoRouteIfNeeded
} = require('../services/autoRouteService');
const {
    acquireTransferCooldown,
    releaseTransferCooldown
} = require('../services/transferCooldownService');
const {
    isMongoTransactionFallbackError,
    requiresMongoTransactions,
    financialTransactionsUnavailableError
} = require('../services/walletService');
const { normalizeWhatsAppPhone } = require('../services/whatsappService');
const { sanitizeStatementText } = require('../utils/accountStatementPrivacy');
const { normalizeStoredBank } = require('../utils/egyptianBanks');
const { validateTransferInput } = require('../utils/transferServiceRules');
const { buildMerchantRates } = require('../utils/merchantRates');
const logger = require('../utils/logger');
const { apiKeyQuery } = require('../utils/merchantIntegrationPolicy');
const merchantIdempotency = require('../services/merchantIdempotencyService');
const recordApiEvent = (req, merchant, code, httpStatus) => require('../services/merchantIntegrationEventService').recordEvent(
    { ownerModel:merchant.entityModel, ownerId:merchant._id, tenantId:merchant.tenantId }, code,
    { operation:req.path.startsWith('/status/')?'status':req.path==='/balance'?'balance':'transfer',httpStatus,sourceIp:require('../utils/merchantIpPolicy').sourceIp(req) }
);

const MERCHANT_TRANSFER_MIN_AMOUNT = 100;
const MERCHANT_TRANSFER_MAX_AMOUNT = 50000;
const BANK_METHODS = new Set(['mobile', 'account', 'iban', 'ipa']);
const MERCHANT_CANCELLED_STATUSES = new Set(['rejected', 'cancelled', 'canceled', 'cancelled_by_admin', 'failed']);

const merchantRequestError = (statusCode, message, code = undefined) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.clientMessage = message;
    if (code) error.code = code;
    return error;
};

const resolveMerchantExecutionEntries = (transaction = {}) => {
    const entries = Array.isArray(transaction.executorSenderEntries)
        ? transaction.executorSenderEntries
            .map((entry) => {
                const phoneNumber = String(entry?.phone || '').trim();
                const amount = Number(entry?.amount);
                if (!phoneNumber || !Number.isFinite(amount) || amount <= 0) return null;
                return { phone_number: phoneNumber, amount_egp: amount };
            })
            .filter(Boolean)
        : [];

    // Older completed operations may have one execution number without the
    // structured split entries. Preserve a useful response for those records.
    if (entries.length === 0) {
        const phoneNumber = String(transaction.executorExecutionNumber || '').trim();
        const amount = Number(transaction.amount);
        if (/^\d{9,15}$/.test(phoneNumber) && Number.isFinite(amount) && amount > 0) {
            entries.push({ phone_number: phoneNumber, amount_egp: amount });
        }
    }

    return entries;
};

const resolveMerchantCancellationData = (transaction = {}) => {
    const isCancelled = MERCHANT_CANCELLED_STATUSES.has(String(transaction.status || '').trim());
    if (!isCancelled) {
        return {
            cancellation_reason: null,
            cancellation_number: null,
            cancelled_at: null
        };
    }

    const cancelledAt = transaction.cancelledAt ? new Date(transaction.cancelledAt) : null;

    return {
        cancellation_reason: sanitizeStatementText(
            transaction.cancellationReason,
            'تم إلغاء العملية'
        ),
        cancellation_number: String(transaction.cancellationNumber || '').trim() || null,
        cancelled_at: cancelledAt && !Number.isNaN(cancelledAt.getTime())
            ? cancelledAt.toISOString()
            : null
    };
};

const resolveMerchantExecutorData = (transaction = {}, fallbackExecutor = null) => {
    const executorNumber = [
        transaction.executorExecutionNumber,
        transaction.executorSenderPhone,
        transaction.apiResultData?.referenceNumber,
        transaction.apiResultData?.externalTransactionId,
        transaction.apiResultData?.providerTransactionId
    ].map((value) => String(value || '').trim()).find(Boolean) || null;

    const executorName = String(
        transaction.executorName
        || transaction.executorGroupName
        || fallbackExecutor?.name
        || ''
    ).trim() || null;
    const executedNumbers = resolveMerchantExecutionEntries(transaction);

    return {
        executor_name: executorName,
        // This value remains null until the executor or the API provider records
        // the actual execution/sender number. It is never guessed by the system.
        executor_number: executorNumber,
        executed_numbers: executedNumbers,
        is_split_execution: executedNumbers.length > 1
    };
};

const normalizeReceiptWhatsAppNumber = (value) => {
    const rawValue = String(value || '').trim();
    if (!rawValue) return '';

    try {
        return normalizeWhatsAppPhone(rawValue);
    } catch (error) {
        throw merchantRequestError(
            400,
            error.message || 'رقم واتساب غير صالح.',
            error.code || 'WHATSAPP_PHONE_INVALID'
        );
    }
};

const customerFacingNotes = (notes) => {
    const raw = String(notes || '').trim();
    if (!raw) return '';
    const beforeApiLog = raw.split(/---\s*سجل\s+الـ\s+API/i)[0].trim();
    const legacyTransferMatch = beforeApiLog.match(/(?:تحويل رصيد صادر إلى|تحويل رصيد وارد من).*\|\s*(.+)$/);
    if (legacyTransferMatch) return legacyTransferMatch[1].trim();
    const systemPatterns = [
        /^سبب الرفض:/,
        /^\[تم /,
        /^\[فشل /,
        /^\[معلقة /,
        /^\[رقم الإلغاء:/,
        /^تحويل رصيد صادر إلى/,
        /^تحويل رصيد وارد من/,
        /^تمويل نقطة بيع/,
        /^سحب رصيد من نقطة بيع/,
        /^\[طلب وارد عبر API/
    ];
    return beforeApiLog.split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .filter((line) => /رقم المحول|رقم المرسل|الرقم المرجعي|مرجع|reference|ref/i.test(line) || !systemPatterns.some((pattern) => pattern.test(line)))
        .join('\n')
        .trim();
};

const withOptionalTransaction = async (work, required = false) => {
    let session;
    try {
        session = await mongoose.startSession();
        // The driver retries transient transaction bodies after rollback, but
        // retries only commit when its acknowledgement is uncertain. No HTTP,
        // routing or event publishing is allowed inside this callback.
        const retryDeadline = performance.now() + 15000;
        return await session.withTransaction(() => {
            // Enforce the retry budget even when the driver treats timeoutMS as a no-op.
            // A repeated body follows a rollback. Commit retries remain owned by the driver.
            if (performance.now() >= retryDeadline) {
                throw merchantRequestError(503, 'النظام مزدحم. أعد المحاولة بعد قليل.', 'TRANSFER_BUSY');
            }
            return work(session);
        });
    } catch (error) {
        if (session) {
            try { await session.abortTransaction(); } catch (_) {}
        }
        const transactionUnavailable = !session || isMongoTransactionFallbackError(error);
        if (transactionUnavailable && (required || requiresMongoTransactions())) {
            throw financialTransactionsUnavailableError(error);
        }
        if (isMongoTransactionFallbackError(error)) {
            return work(null);
        }
        throw error;
    } finally {
        if (session) {
            await session.endSession();
        }
    }
};
const transferResponse = (result, receiptWhatsAppNumber) => ({
    status: 'success', message: 'تم استلام الطلب بنجاح وهو الآن قيد المعالجة',
    data: {
        transaction_id: result.tx._id, invoice_number: result.tx.customId, status: result.tx.status,
        ...(result.tx.serviceDetails?.bankMethod ? { bank_method: result.tx.serviceDetails.bankMethod } : {}),
        amount_egp: result.tx.amount, exchange_rate: result.exchangeRate, cost_lyd: result.tx.costLYD,
        balance: result.balanceAfter, receipt_whatsapp_number: receiptWhatsAppNumber || null,
        ...resolveMerchantExecutorData(result.tx, result.autoRouteExecutor),
        ...resolveMerchantCancellationData(result.tx)
    }
});

const merchantApiAuth = async (req, res, next) => {
    try {
        const apiKey = req.headers['x-api-key'];
        if (typeof apiKey !== 'string' || !apiKey || apiKey.length > 256) {
            return res.status(401).json({ status: 'failed', message: 'مفتاح المصادقة x-api-key مفقود' });
        }

        const company = await ClientBot.findOne(apiKeyQuery(apiKey, 'token')).lean();
        if (company) {
            if (!require('../utils/merchantIpPolicy').ipAllowed(req, company)) {
                void recordApiEvent(req,{...company,entityModel:'ClientCompany'},'IP_NOT_ALLOWED',403);
                return res.status(403).json({ status:'failed', code:'IP_NOT_ALLOWED', message:'عنوان IP غير مسموح لهذا الحساب.' });
            }
            req.merchant = {
                ...company,
                merchantType: 'company',
                entityModel: 'ClientCompany',
                transactionUserId: 'api_merchant'
            };
            return next();
        }

        const agent = await User.findOne({
            ...apiKeyQuery(apiKey, 'apiToken'),
            role: 'agent'
        }).lean();
        if (!agent) {
            return res.status(401).json({ status: 'failed', message: 'مفتاح المصادقة غير صحيح أو الحساب موقوف' });
        }
        if (!require('../utils/merchantIpPolicy').ipAllowed(req, agent)) {
            void recordApiEvent(req,{...agent,entityModel:'User'},'IP_NOT_ALLOWED',403);
            return res.status(403).json({ status:'failed', code:'IP_NOT_ALLOWED', message:'عنوان IP غير مسموح لهذا الحساب.' });
        }

        req.merchant = {
            ...agent,
            merchantType: 'agent',
            entityModel: 'User',
            transactionUserId: agent.phone || agent.webUsername || String(agent._id)
        };
        return next();
    } catch (_error) {
        return res.status(500).json({ status: 'failed', message: 'حدث خطأ داخلي أثناء التحقق من التاجر' });
    }
};

router.get('/balance', merchantApiAuth, async (req, res) => {
    const settings = await Settings.findOne({}).lean();
    const customRate = getCompanyServiceRates(req.merchant, settings).vodafone;

    res.json({
        status: 'success',
        data: {
            merchant_name: req.merchant.name,
            balance: req.merchant.balance,
            exchange_rate: customRate
        }
    });
});

router.get('/rates', merchantApiAuth, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const settings = await Settings.findOne({}).lean();
        return res.json({ status: 'success', data: buildMerchantRates(req.merchant, settings) });
    } catch (_) {
        return res.status(500).json({ status: 'failed', message: 'تعذر قراءة أسعار الخدمات.' });
    }
});

router.post(['/transfer', '/transfer/bank/:method'], merchantApiAuth, async (req, res) => {
    let cooldownLock = null;
    let idempotency = null;
    try {
        const { target_number, amount, transfer_type, beneficiary_name, data_entry_acknowledged } = req.body || {};
        const bankMethod = req.params.method;
        if (bankMethod && !BANK_METHODS.has(bankMethod)) {
            return res.status(400).json({ status: 'failed', code: 'BANK_METHOD_UNSUPPORTED', message: 'طريقة التحويل البنكي غير مدعومة.' });
        }
        if (bankMethod && transfer_type !== undefined && resolveTransferServiceKey(transfer_type) !== 'bank_account') {
            return res.status(400).json({ status: 'failed', code: 'BANK_TRANSFER_TYPE_MISMATCH', message: 'المسار مخصص للتحويل البنكي.' });
        }
        const amountValue = Number(amount);
        const destination = bankMethod
            ? (typeof target_number === 'string' ? target_number.replace(/\s+/g, '') : '')
            : (target_number ? target_number.toString().trim() : '');
        const beneficiaryName = typeof beneficiary_name === 'string' ? beneficiary_name.trim() : '';
        const serviceKey = bankMethod ? 'bank_account' : resolveTransferServiceKey(transfer_type || 'vodafone');
        const receiptWhatsAppNumber = normalizeReceiptWhatsAppNumber(
            req.body?.whatsapp_number ?? req.body?.client_phone
        );

        if (!bankMethod && !/^\d{11}$/.test(destination)) {
            return res.status(400).json({ status: 'failed', message: 'رقم الهاتف غير صالح. يجب أن يتكون من 11 رقماً.' });
        }
        if (
            !Number.isFinite(amountValue)
            || amountValue < MERCHANT_TRANSFER_MIN_AMOUNT
            || amountValue > MERCHANT_TRANSFER_MAX_AMOUNT
        ) {
            return res.status(400).json({
                status: 'failed',
                code: 'AMOUNT_OUT_OF_RANGE',
                message: `قيمة العملية يجب أن تكون بين ${MERCHANT_TRANSFER_MIN_AMOUNT} و${MERCHANT_TRANSFER_MAX_AMOUNT} جنيه مصري.`
            });
        }

        if (!serviceKey) {
            return res.status(400).json({ status: 'failed', message: 'نوع التحويل غير مدعوم' });
        }

        const storedBank = normalizeStoredBank({
            transferType: serviceKey,
            bankCode: req.body?.bank_code || req.body?.bankCode,
            bankName: req.body?.bank_name || req.body?.bankName
        });
        if (storedBank.error) {
            return res.status(400).json({ status: 'failed', code: storedBank.code, message: storedBank.error });
        }
        if (bankMethod) {
            const validationError = validateTransferInput({
                serviceKey, amount: amountValue, destination, beneficiaryName, bankMethod,
                bankCode: storedBank.bank.code,
                enforceDataEntryAcknowledgement: true,
                dataEntryAcknowledged: data_entry_acknowledged === true
            });
            if (validationError) {
                return res.status(400).json({ status: 'failed', code: 'BANK_TRANSFER_INVALID', message: validationError });
            }
        }
        idempotency = merchantIdempotency.prepare(req.merchant, req.headers['idempotency-key'], {
            target_number:destination, amount:amountValue, transfer_type:serviceKey,
            whatsapp_number:receiptWhatsAppNumber || null, bank_code:storedBank.bank?.code || null,
            ...(bankMethod ? { bank_method: bankMethod, beneficiary_name: beneficiaryName } : {})
        });
        const replay = await merchantIdempotency.lookup(idempotency);
        if (replay) return res.set('Idempotency-Replayed','true').json(replay);
        if (idempotency) await merchantIdempotency.assertIndexReady();

        const cooldown = await acquireTransferCooldown({
            ownerModel: req.merchant.entityModel,
            ownerId: req.merchant._id,
            serviceKey,
            recipient: destination,
            amount: amountValue
        });
        cooldownLock = cooldown.lock;

        const result = await withOptionalTransaction(async (session) => {
            const settingsQuery = Settings.findOne({});
            const settings = session ? await settingsQuery.session(session).lean() : await settingsQuery.lean();
            // Intake closure applies only to creation. Existing jobs, provider
            // callbacks, status reads and settlement keep their normal lifecycle.
            if (settings?.isManualClosed) {
                throw merchantRequestError(403, 'استقبال عمليات جديدة متوقف مؤقتًا. تستمر العمليات المسجلة حتى اكتمالها.', 'SYSTEM_CLOSED');
            }
            // The provider integrations do not advertise support for typed bank destinations.
            const autoRouteExecutor = bankMethod ? null : await resolveAutoRouteExecutor(
                settings,
                serviceKey,
                session,
                amountValue
            );
            const exchangeRate = getCompanyServiceRates(req.merchant, settings)[serviceKey];
            if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
                throw merchantRequestError(400, 'سعر الصرف غير صالح');
            }

            const costLYD = Number((amountValue / exchangeRate).toFixed(3));
            const merchantUpdateOptions = { returnDocument: 'after' };
            if (session) merchantUpdateOptions.session = session;

            const isAgentMerchant = req.merchant.merchantType === 'agent';
            const MerchantModel = isAgentMerchant ? User : ClientBot;
            const minBalance = Number((costLYD - Math.max(0, Number(req.merchant.creditLimit) || 0)).toFixed(3));
            const merchantQuery = {
                _id: req.merchant._id,
                status: 'active',
                balance: { $gte: minBalance }
            };
            if (isAgentMerchant) merchantQuery.role = 'agent';

            const updatedMerchant = await MerchantModel.findOneAndUpdate(
                merchantQuery,
                { $inc: { balance: -costLYD } },
                merchantUpdateOptions
            );

            if (!updatedMerchant) {
                throw merchantRequestError(400, 'رصيد التاجر غير كافٍ لإتمام الطلب');
            }

            const now = new Date();
            const yy = now.getFullYear().toString().slice(-2);
            const mm = (now.getMonth() + 1).toString().padStart(2, '0');
            const counterOptions = { upsert: true, returnDocument: 'after' };
            if (session) counterOptions.session = session;

            const counter = await Counter.findOneAndUpdate(
                { name: 'transaction' },
                { $inc: { value: 1 } },
                counterOptions
            );
            const customId = `ATT-${yy}${mm}-${counter.value.toString().padStart(4, '0')}`;

            const txData = {
                tenantId: req.merchant.tenantId || req.tenant?._id || undefined,
                userId: req.merchant.transactionUserId,
                clientActorId: String(req.merchant._id),
                clientActorModel: req.merchant.entityModel,
                companyId: isAgentMerchant ? undefined : req.merchant._id,
                amount: amountValue,
                costLYD,
                exchangeRate,
                ...(bankMethod ? { accountNumber: destination, accountName: beneficiaryName } : { vodafoneNumber: destination }),
                status: 'pending',
                customId,
                companyName: req.merchant.name,
                employeeName: 'ربط آلي (Merchant API)',
                transferType: serviceKey,
                ...cooldown.guardFields,
                notes: '',
                adminNotes: '[طلب وارد عبر API التاجر الخارجي]',
                ...(idempotency ? { idempotencyKey:idempotency.key, idempotencyFingerprint:idempotency.fingerprint } : {}),
                executorGroupId: undefined,
                serviceDetails: (() => {
                    const details = {
                        ...(receiptWhatsAppNumber ? { clientPhone: receiptWhatsAppNumber } : {}),
                        ...(storedBank.bank ? { bankCode: storedBank.bank.code, bankName: storedBank.bank.nameAr } : {}),
                        ...(bankMethod ? { bankMethod, dataEntryAcknowledged: true, dataEntryAcknowledgedAt: now } : {})
                    };
                    return Object.keys(details).length ? details : undefined;
                })()
            };
            if (autoRouteExecutor) applyAutoRouteFields(txData, autoRouteExecutor);
            const tx = session
                ? (await Transaction.create([txData], { session }))[0]
                : await Transaction.create(txData);

            const balanceAfter = Number(updatedMerchant.balance || 0);
            const ledgerEntry = new Ledger({
                tenantId: req.merchant.tenantId || req.tenant?._id || undefined,
                entityId: req.merchant._id,
                entityModel: req.merchant.entityModel,
                transactionId: customId,
                type: 'TRANSFER',
                amount: -costLYD,
                balanceBefore: balanceAfter + costLYD,
                balanceAfter,
                description: `Merchant API transfer ${customId}`
            });
            if (session) {
                await ledgerEntry.save({ session });
            } else {
                await ledgerEntry.save();
            }

            const completed = { tx, exchangeRate, balanceAfter, autoRouteExecutor };
            completed.response = transferResponse(completed, receiptWhatsAppNumber);
            await merchantIdempotency.persist(idempotency, tx, completed.response, session);
            return completed;
        }, Boolean(idempotency));

        if (result.autoRouteExecutor) {
            enqueueAutoRouteIfNeeded(result.tx, result.autoRouteExecutor).catch((err) => {
                console.error('[Merchant API] Auto-route enqueue failed:', err.message);
            });
        }
        eventBus.publish('transfer:created', {
            tx: result.tx,
            companyName: req.merchant.name,
            employeeName: 'Merchant API'
        });

        return res.json(result.response);
    } catch (error) {
        if (idempotency && (merchantIdempotency.concurrent(error) || error.statusCode === 429)) {
            try {
                const replay = await merchantIdempotency.lookup(idempotency);
                if (replay) return res.set('Idempotency-Replayed','true').json(replay);
                if (merchantIdempotency.concurrent(error)) {
                    res.set('Retry-After','2');
                    error = merchantIdempotency.error('IDEMPOTENCY_IN_PROGRESS','الطلب قيد التحقق. أعد المحاولة بالمفتاح نفسه.');
                }
            } catch (recoveryError) { error = recoveryError; }
        }
        void recordApiEvent(req,req.merchant,error.code,error.statusCode||500);
        logger.error('Merchant API transfer failed', { error: error.message, code: error.code });
        if (error?.code === 'TRANSFER_BUSY') res.set('Retry-After', '2');
        if (error && error.statusCode) {
            return res.status(error.statusCode).json({
                status: 'failed',
                code: error.code,
                message: error.clientMessage || error.message,
                cooldown_type: error.cooldownType,
                retry_after_seconds: error.retryAfterSeconds,
                retry_at: error.retryAt
            });
        }
        return res.status(500).json({ status: 'failed', message: 'حدث خطأ داخلي أثناء معالجة الطلب' });
    } finally {
        await releaseTransferCooldown(cooldownLock);
    }
});

router.get('/status/:reference_id', merchantApiAuth, async (req, res) => {
    try {
        let tenantFilter = {};
        if (require('../middlewares/tenantResolver').tenantMode() === 'multi') {
            const tenantId = req.merchant.tenantId || null;
            tenantFilter = { tenantId };
            if (tenantId && String(tenantId) === String(process.env.DEFAULT_TENANT_ID || '').trim()) {
                tenantFilter = { $or: [{ tenantId }, { tenantId: null }] };
            }
        }
        const ownershipFilter = req.merchant.merchantType === 'agent'
            ? {
                clientActorModel: 'User',
                clientActorId: req.merchant._id,
                companyId: null,
                isSubAccountTx: { $ne: true }
            }
            : { companyId: req.merchant._id };
        let tx = await Transaction.findOne({
            ...ownershipFilter,
            ...tenantFilter,
            customId: req.params.reference_id
        }).select('+executorExecutionNumber +executorSenderEntries').lean();
        if (!tx && req.merchant.merchantType === 'agent') {
            const legacy = await Transaction.findOne({
                ...tenantFilter, customId: req.params.reference_id,
                companyId: null, isSubAccountTx: { $ne: true },
                clientActorId: null, clientActorModel: { $in: [null, 'User'] }
            }).select('+executorExecutionNumber +executorSenderEntries').lean();
            // A historical wallet debit binds legacy invoices even after a phone or username changes.
            if (legacy && await Ledger.exists({
                ...tenantFilter, entityId: req.merchant._id, entityModel: 'User',
                transactionId: legacy.customId, type: 'TRANSFER', amount: { $lt: 0 }
            })) tx = legacy;
        }
        if (!tx) {
            return res.status(404).json({ status: 'failed', message: 'لا يوجد طلب بهذا الرقم المرجعي' });
        }

        res.json({
            status: 'success',
            data: {
                transaction_id: tx._id,
                reference_id: tx.customId,
                target_number: tx.serviceDetails?.bankMethod ? (tx.accountNumber || tx.vodafoneNumber) : tx.vodafoneNumber,
                ...(tx.serviceDetails?.bankMethod ? { bank_method: tx.serviceDetails.bankMethod } : {}),
                amount_egp: tx.amount,
                exchange_rate: tx.exchangeRate || 1,
                cost_lyd: tx.costLYD || tx.amount,
                status: tx.status,
                notes: customerFacingNotes(tx.notes) || 'لا يوجد ملاحظات',
                receipt_whatsapp_number: tx.serviceDetails?.clientPhone || null,
                ...resolveMerchantExecutorData(tx),
                ...resolveMerchantCancellationData(tx)
            }
        });
    } catch (_error) {
        res.status(500).json({ status: 'failed', message: 'خطأ داخلي' });
    }
});

module.exports = router;
