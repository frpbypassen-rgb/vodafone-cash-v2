'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
    findBrowserExecutable,
    getSharedBrowser,
    logoDataUri,
    renderView
} = require('./reportPdfService');
const { EGYPTIAN_BANKS } = require('../utils/egyptianBanks');

const SERVICE_LABELS = Object.freeze({
    vodafone: 'محافظ كاش',
    post_account: 'بريد حساب',
    post_card: 'بريد بطاقة',
    bank_account: 'حساب بنكي',
    sefa_niger: 'سيفا للنيجر',
    bankak_sudan: 'بنكك للسودان'
});

const API_PATH = '/api/v1/merchant';
const MERCHANT_TRANSFER_MIN_AMOUNT = 100;
const MERCHANT_TRANSFER_MAX_AMOUNT = 50000;
const SAMPLE_TARGET = '01000000000';
const BANK_EXAMPLES = [
    ['mobile', 'رقم هاتف', SAMPLE_TARGET, 'nbe', 1000],
    ['account', 'حساب محلي', '0012345678901234', 'bmisr', 2500],
    ['iban', 'حساب مصرفي دولي', 'EG000000000000000000000000000', 'nbe', 1000],
    ['ipa', 'عنوان دفع إنستاباي', 'demo@instapay', 'nbe', 1000]
];
const guideFigure = (file, mime) => {
    const bytes = fs.readFileSync(path.join(__dirname, '../docs/merchant-guide', file));
    return `data:${mime};base64,${bytes.toString('base64')}`;
};
const SERVICE_REQUEST_NOTES = Object.freeze({
    vodafone: 'أرسل رقم المحفظة المستفيدة في target_number. يمكن تحديد رقم واتساب مستقل لاستلام الإيصال.',
    post_account: 'استخدم رمز بريد الحساب. إذا كان معرّف الحساب البريدي لا يطابق شرط 11 رقمًا، نسّق مسار الإدخال مع الإدارة قبل الإرسال.',
    post_card: 'استخدم رمز بريد البطاقة بعد تأكيد طريقة التنفيذ مع الإدارة. هذه الواجهة لا تستقبل صورة البطاقة أو رقمًا قوميًا من 14 رقمًا.',
    bank_account: 'أرسل bank_code من دليل البنوك. حقل target_number في هذه الواجهة يقبل 11 رقمًا، والـIBAN لا يطابق هذه الصيغة.',
    sefa_niger: 'أكد مع الإدارة صيغة رقم المستفيد ووحدة مبلغ هذه الخدمة قبل إرسال طلب إنتاج.',
    bankak_sudan: 'أكد مع الإدارة صيغة رقم المستفيد ووحدة مبلغ هذه الخدمة قبل إرسال طلب إنتاج.'
});

const serviceRequest = (key) => ({
    target_number: SAMPLE_TARGET,
    amount: 1000,
    transfer_type: key,
    ...(key === 'bank_account' ? { bank_code: 'nbe' } : {}),
    ...(key === 'vodafone' ? { whatsapp_number: '01100000000' } : {})
});

const normalizeOrigin = (value) => String(value || '').trim().replace(/\/+$/, '');

const resolvePublicApiOrigin = (req) => {
    const configured = normalizeOrigin(process.env.PUBLIC_APP_URL || process.env.APP_URL);
    if (/^https?:\/\//i.test(configured)) return configured;

    const forwardedProto = String(req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim();
    const protocol = forwardedProto || req.protocol || 'http';
    const host = String(req.get?.('host') || `127.0.0.1:${process.env.PORT || 3000}`).trim();
    return `${protocol}://${host}`;
};

const formatRate = (value) => {
    const rate = Number(value);
    return Number.isFinite(rate) && rate > 0 ? rate.toFixed(2) : 'غير متاح';
};

const accountLabel = (accountType) => accountType === 'agent' ? 'وكيل' : 'شركة';

const accountReference = (account = {}) => (
    account.accountCode || account.agentCode || String(account._id || '').slice(-8) || 'غير محدد'
);

const buildIntegrationDocumentData = ({
    account,
    accountType,
    apiKey,
    apiOrigin,
    serviceRates = {},
    environment = 'production',
    generatedAt = new Date()
}) => {
    const origin = normalizeOrigin(apiOrigin);
    const basePath = `${origin}${API_PATH}`;
    const profile = account.businessProfile || {};
    const reference = accountReference(account);
    const documentPrefix = accountType === 'agent' ? 'AG' : 'CO';
    const datePart = new Date(generatedAt).toISOString().slice(0, 10).replace(/-/g, '');
    const isSandbox = environment === 'sandbox';

    return {
        logoDataUri: logoDataUri(),
        figures: {
            journey: guideFigure('transfer-journey.svg', 'image/svg+xml'),
            phone: guideFigure('phone-order.svg', 'image/svg+xml'),
            account: guideFigure('account-entry.png', 'image/png'),
            postalAccount: guideFigure('postal-account.png', 'image/png'),
            postalCard: guideFigure('postal-card.png', 'image/png')
        },
        generatedAt,
        documentNumber: `${isSandbox ? 'SBX-API' : 'API'}-${documentPrefix}-${reference}-${datePart}`,
        environment: {
            isSandbox,
            label: isSandbox ? 'بيئة الاختبار المعزولة' : 'بيئة الإنتاج',
            warning: isSandbox
                ? 'هذه بيانات اختبار فقط. لا تُرسل عمليات مالية حقيقية ولا تستخدم مفتاح الإنتاج في هذه البيئة.'
                : 'هذه بيانات إنتاج. احفظ مفتاح API في Secret Manager ولا تشاركه مع أي جهة غير مخولة.'
        },
        account: {
            name: account.name || 'جهة غير مسماة',
            typeLabel: accountLabel(accountType),
            accountCode: reference,
            phone: account.role === 'agent' ? (account.contactPhone || account.phone || 'غير مسجل') : (account.phone || 'غير مسجل'),
            contactName: profile.contactName || account.name || 'غير مسجل',
            email: profile.email || 'غير مسجل',
            city: profile.city || 'غير مسجل',
            address: profile.address || 'غير مسجل',
            registrationNumber: profile.registrationNumber || 'غير مسجل',
            statusLabel: account.status === 'active' ? 'نشط وجاهز للربط' : 'موقوف حتى يتم تنشيط الحساب',
            apiKey: String(apiKey || '').trim()
        },
        api: {
            origin,
            basePath,
            balanceUrl: `${basePath}/balance`,
            ratesUrl: `${basePath}/rates`,
            transferUrl: `${basePath}/transfer`,
            statusUrl: `${basePath}/status/{invoice_number}`
        },
        transferPolicy: {
            minAmount: MERCHANT_TRANSFER_MIN_AMOUNT,
            maxAmount: MERCHANT_TRANSFER_MAX_AMOUNT,
            acceptedWhatsAppField: 'whatsapp_number',
            compatibilityWhatsAppField: 'client_phone'
        },
        services: Object.entries(SERVICE_LABELS).map(([key, label]) => ({
            key,
            label,
            rate: formatRate(serviceRates[key]),
            requestJson: JSON.stringify(serviceRequest(key), null, 2),
            requestNote: SERVICE_REQUEST_NOTES[key]
        })),
        banks: EGYPTIAN_BANKS,
        bankMethods: BANK_EXAMPLES.map(([method, label, target, bank, amount]) => ({
            method,
            label,
            requestJson: JSON.stringify({
                target_number: target, amount, bank_code: bank,
                beneficiary_name: 'مستفيد تجريبي', data_entry_acknowledged: true
            })
        })),
        examples: {
            balanceCurl: `curl --request GET "${basePath}/balance" \\\n  --header "x-api-key: <API_KEY>" \\\n  --header "Accept: application/json"`,
            transferCurl: `curl --request POST "${basePath}/transfer" \\\n  --header "x-api-key: <API_KEY>" \\\n  --header "Idempotency-Key: <ORDER_KEY>" \\\n  --header "Content-Type: application/json" \\\n  --header "Accept: application/json" \\\n  --data '{\n    "target_number": "01012345678",\n    "amount": 1000,\n    "transfer_type": "bank_account",\n    "bank_code": "nbe",\n    "whatsapp_number": "01100000000"\n  }'`,
            statusCurl: `curl --request GET "${basePath}/status/ATT-2608-0001" \\\n  --header "x-api-key: <API_KEY>" \\\n  --header "Accept: application/json"`,
            transferJson: JSON.stringify({
                target_number: '01012345678',
                amount: 1000,
                transfer_type: 'vodafone',
                whatsapp_number: '01100000000'
            }, null, 2),
            transferResponse: JSON.stringify({
                status: 'success',
                data: {
                    invoice_number: 'ATT-2608-0001',
                    status: 'pending',
                    amount_egp: 1000,
                    exchange_rate: 5.95,
                    cost_lyd: 168.067,
                    balance: 9831.933,
                    receipt_whatsapp_number: '201100000000',
                    executor_name: 'مجموعة التنفيذ',
                    executor_number: null,
                    executed_numbers: [],
                    is_split_execution: false,
                    cancellation_reason: null,
                    cancellation_number: null,
                    cancelled_at: null
                }
            }, null, 2),
            statusResponse: JSON.stringify({
                status: 'success',
                data: {
                    reference_id: 'ATT-2608-0001',
                    status: 'completed',
                    amount_egp: 1000,
                    executor_name: 'فريق التنفيذ',
                    executor_number: '01011111111',
                    is_split_execution: true,
                    executed_numbers: [
                        { phone_number: '01011111111', amount_egp: 600 },
                        { phone_number: '01022222222', amount_egp: 400 }
                    ],
                    cancellation_reason: null,
                    cancellation_number: null,
                    cancelled_at: null
                }
            }, null, 2),
            cancelledStatusResponse: JSON.stringify({
                status: 'success',
                data: {
                    reference_id: 'ATT-2608-0001',
                    status: 'rejected',
                    cancellation_reason: 'رقم المستلم غير صحيح',
                    cancellation_number: 'CAN-2608-0001',
                    cancelled_at: '2026-09-02T10:15:00.000Z'
                }
            }, null, 2)
        }
    };
};

const generateAccountIntegrationPdf = async (app, documentData) => {
    const executablePath = await findBrowserExecutable();
    if (!executablePath) {
        const error = new Error('PDF_BROWSER_NOT_FOUND');
        error.code = 'PDF_BROWSER_NOT_FOUND';
        throw error;
    }

    const html = await renderView(app, 'account_integration_pdf', documentData);
    let page;
    try {
        const browser = await getSharedBrowser(executablePath);
        page = await browser.newPage();
        await page.setContent(html, { waitUntil: 'load', timeout: 30000 });
        await page.emulateMediaType('print');
        const pdf = await page.pdf({
            format: 'A4',
            landscape: false,
            printBackground: true,
            preferCSSPageSize: true,
            margin: { top: '8mm', right: '8mm', bottom: '14mm', left: '8mm' },
            displayHeaderFooter: true,
            headerTemplate: '<div></div>',
            footerTemplate: `
                <div style="width:100%;padding:0 10mm;font-family:Arial,sans-serif;font-size:8px;color:#52616b;display:flex;justify-content:space-between;direction:rtl;">
                    <span>Power Pay AL-Ahram | ${documentData.publicGuide ? 'دليل ربط التاجر' : 'وثيقة ربط API خاصة'}</span>
                    <span>صفحة <span class="pageNumber"></span> من <span class="totalPages"></span></span>
                </div>
            `
        });
        return Buffer.from(pdf);
    } finally {
        if (page) await page.close().catch(() => {});
    }
};

module.exports = {
    API_PATH,
    MERCHANT_TRANSFER_MIN_AMOUNT,
    MERCHANT_TRANSFER_MAX_AMOUNT,
    SERVICE_LABELS,
    buildIntegrationDocumentData,
    generateAccountIntegrationPdf,
    resolvePublicApiOrigin
};
