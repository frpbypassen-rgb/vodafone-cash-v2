'use strict';

const fs = require('fs');
const path = require('path');
const ejs = require('ejs');
const { normalizeStoredBank, EGYPTIAN_BANKS } = require('../utils/egyptianBanks');
const { resolveTransferServiceKey } = require('../utils/rateHelper');

jest.mock('../services/reportPdfService', () => ({
    findBrowserExecutable: jest.fn(),
    getSharedBrowser: jest.fn(),
    logoDataUri: jest.fn(() => ''),
    renderView: jest.fn()
}));

const {
    API_PATH,
    buildIntegrationDocumentData,
    resolvePublicApiOrigin
} = require('../services/accountIntegrationPdfService');

describe('Account integration PDF document data', () => {
    const account = {
        _id: '66a112233445566778899001',
        name: 'شركة الربط التجريبية',
        phone: '0912345678',
        accountCode: '12345',
        status: 'active',
        businessProfile: {
            contactName: 'أحمد مسؤول الربط',
            email: 'integration@example.test',
            city: 'طرابلس',
            address: 'حي الأعمال',
            registrationNumber: 'REG-2026-01'
        }
    };

    test('builds a company-specific document with exact API routes and no key in examples', () => {
        const documentData = buildIntegrationDocumentData({
            account,
            accountType: 'company',
            apiKey: 'company-private-key-123',
            apiOrigin: 'https://pay.example.test/',
            serviceRates: { vodafone: 5.95, post_account: 5.9 },
            generatedAt: new Date('2026-08-08T10:00:00.000Z')
        });

        expect(documentData.documentNumber).toBe('API-CO-12345-20260808');
        expect(documentData.account.apiKey).toBe('company-private-key-123');
        expect(documentData.api.basePath).toBe(`https://pay.example.test${API_PATH}`);
        expect(documentData.api.transferUrl).toBe(`https://pay.example.test${API_PATH}/transfer`);
        expect(documentData.api.statusUrl).toBe(`https://pay.example.test${API_PATH}/status/{invoice_number}`);
        expect(documentData.transferPolicy).toEqual(expect.objectContaining({
            minAmount: 100,
            maxAmount: 50000,
            acceptedWhatsAppField: 'whatsapp_number'
        }));
        expect(documentData.services).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'vodafone', rate: '5.95' }),
            expect.objectContaining({ key: 'post_account', rate: '5.90' })
        ]));
        expect(documentData.examples.transferCurl).toContain('x-api-key: <API_KEY>');
        expect(documentData.examples.transferCurl).not.toContain('company-private-key-123');
        expect(documentData.examples.transferCurl).toContain('whatsapp_number');
        for (const key of ['balanceCurl', 'transferCurl', 'statusCurl'])
            expect(documentData.examples[key]).not.toMatch(/\n\+/);
        expect(documentData.examples.transferResponse).toContain('executor_number');
        expect(documentData.examples.statusResponse).toContain('executed_numbers');
        expect(documentData.examples.cancelledStatusResponse).toContain('cancellation_reason');
        expect(documentData.services).toHaveLength(6);
        for (const service of documentData.services) {
            const request = JSON.parse(service.requestJson);
            expect(resolveTransferServiceKey(request.transfer_type)).toBe(service.key);
            expect(request.target_number).toMatch(/^\d{11}$/);
            expect(request.amount).toBeGreaterThanOrEqual(documentData.transferPolicy.minAmount);
            expect(request.amount).toBeLessThanOrEqual(documentData.transferPolicy.maxAmount);
            const bank = normalizeStoredBank({ transferType: service.key, bankCode: request.bank_code });
            expect(bank.error).toBeNull();
            expect(bank.required).toBe(service.key === 'bank_account');
        }
        expect(documentData.banks).toBe(EGYPTIAN_BANKS);
    });

    test('renders a complete Arabic document with the assigned key and account data', () => {
        const documentData = buildIntegrationDocumentData({
            account,
            accountType: 'company',
            apiKey: 'company-private-key-123',
            apiOrigin: 'https://pay.example.test',
            serviceRates: { vodafone: 5.95 },
            generatedAt: new Date('2026-08-08T10:00:00.000Z')
        });
        const template = fs.readFileSync(path.join(__dirname, '../views/account_integration_pdf.ejs'), 'utf8');
        const html = ejs.render(template, documentData);

        expect(html).toContain('وثيقة ربط واجهة API');
        expect(html).toContain('شركة الربط التجريبية');
        expect(html).toContain('company-private-key-123');
        expect(html).toContain('/api/v1/merchant/transfer');
        expect(html).toContain('/api/v1/merchant/rates');
        expect(html).toContain('rates.updated');
        expect(html).toContain('whatsapp_number');
        expect(html).toContain('50,000');
        expect(html).toContain('يتوقف المفتاح السابق فورًا');
        expect(html).toContain('واتساب فقط');
        expect(html).toContain('executed_numbers');
        expect(html).toContain('cancellation_reason');
        expect(html).toContain('أمثلة الربط حسب الخدمة');
        expect(html).toContain('دليل رموز البنوك المصرية');
        expect(html).toContain('BANK_REQUIRED');
        expect(html).toContain('BANK_INVALID');
    });

    test('keeps the public guide and Postman requests aligned with the documented bank and postal payloads', () => {
        const data = buildIntegrationDocumentData({
            account,
            accountType: 'company',
            apiKey: 'private-fixture-key',
            apiOrigin: 'https://sandbox.example.invalid',
            environment: 'sandbox'
        });
        const template = fs.readFileSync(path.join(__dirname, '../views/account_integration_pdf.ejs'), 'utf8');
        const html = ejs.render(template, { ...data, publicGuide: true });
        expect(html).not.toContain(data.account.apiKey);
        expect(html).not.toContain(account.phone);
        expect(html).toContain('Idempotency-Key: &lt;ORDER_KEY&gt;');
        for (const method of ['رقم هاتف', 'IPA', 'حساب محلي', 'IBAN', 'بطاقة البنك', 'post_account', 'post_card'])
            expect(html).toContain(method);
        for (const [, anchor] of html.matchAll(/href="#([^"]+)"/g)) expect(html).toContain('id="' + anchor + '"');
        for (const figure of Object.values(data.figures)) {
            expect(html).toContain('src="' + figure + '"');
            const bytes = Buffer.from(figure.split(',')[1], 'base64');
            if (figure.startsWith('data:image/png;')) expect(bytes.subarray(1, 4).toString()).toBe('PNG');
            else expect(bytes.toString('utf8')).toContain('<svg');
        }
        expect(html).toContain('0012345678901234');

        const collection = require('../docs/AhramPay-Merchant-Bank-Post.postman_collection.json');
        expect(collection.auth.apikey).toContainEqual({ key: 'key', value: 'x-api-key', type: 'string' });
        const sends = collection.item.filter(item => item.request?.method === 'POST');
        const bodies = sends.map(item => JSON.parse(item.request.body.raw));
        expect(bodies.map(body => body.transfer_type)).toEqual(['bank_account', 'post_account', 'post_card']);
        for (const [index, item] of sends.entries()) {
            const body = bodies[index];
            const service = data.services.find(entry => entry.key === body.transfer_type);
            expect(body).toEqual(JSON.parse(service.requestJson));
            expect(item.request.url.raw).toBe('{{baseUrl}}/transfer');
            expect(item.request.header.some(header => header.key === 'Idempotency-Key')).toBe(true);
        }
        const bankFolder = collection.item.find(item => item.name === 'مسارات التحويل البنكي');
        expect(bankFolder.item).toHaveLength(4);
        for (const [index, { method, requestJson }] of data.bankMethods.entries()) {
            expect(html).toContain('/transfer/bank/' + method);
            expect(bankFolder.item[index].request.url.raw).toBe('{{baseUrl}}/transfer/bank/' + method);
            expect(JSON.parse(bankFolder.item[index].request.body.raw)).toEqual(JSON.parse(requestJson));
        }
        expect(collection.item.filter(item => item.request?.method === 'GET').map(item => item.request.url.raw))
            .toEqual(['{{baseUrl}}/balance', '{{baseUrl}}/rates', '{{baseUrl}}/status/{{invoice}}']);
    });

    test('uses a configured public origin before forwarded request headers', () => {
        const previous = process.env.PUBLIC_APP_URL;
        process.env.PUBLIC_APP_URL = 'https://api.power-pay.example/';
        const request = {
            headers: { 'x-forwarded-proto': 'http' },
            protocol: 'http',
            get: jest.fn(() => '127.0.0.1:3002')
        };

        expect(resolvePublicApiOrigin(request)).toBe('https://api.power-pay.example');

        if (previous === undefined) delete process.env.PUBLIC_APP_URL;
        else process.env.PUBLIC_APP_URL = previous;
    });

    test('marks sandbox documents and keeps their endpoint isolated from production', () => {
        const documentData = buildIntegrationDocumentData({
            account,
            accountType: 'agent',
            apiKey: 'sandbox-key-456',
            apiOrigin: 'https://sandbox-api.example.test',
            environment: 'sandbox',
            generatedAt: new Date('2026-08-08T10:00:00.000Z')
        });

        expect(documentData.documentNumber).toBe('SBX-API-AG-12345-20260808');
        expect(documentData.environment).toMatchObject({ isSandbox: true, label: 'بيئة الاختبار المعزولة' });
        expect(documentData.api.basePath).toBe(`https://sandbox-api.example.test${API_PATH}`);
        expect(documentData.examples.balanceCurl).not.toContain('sandbox-key-456');
        const template = fs.readFileSync(path.join(__dirname, '../views/account_integration_pdf.ejs'), 'utf8');
        const html = ejs.render(template, documentData);
        expect(html).toContain('id="sandbox-trial"');
        expect(html).toContain('Idempotency-Replayed: true');
        expect(html).toContain('data.reference_id');
        expect(html).toContain('GET /rates في البيئة نفسها');
        expect(html).not.toContain('class="service-rate"');
        expect(html.split('sandbox-key-456')).toHaveLength(2);
        expect(ejs.render(template, { ...documentData, publicGuide: true })).not.toContain('id="sandbox-trial"');
    });
});
