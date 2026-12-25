'use strict';

const path = require('node:path');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Transaction = require('../models/Transaction');
const { historyPeriod, historyScope } = require('../services/executorSimpleHistoryService');
const { getSimpleHistory, getSimpleHistoryDetail } = require('../controllers/executorReportsController');

jest.setTimeout(60000);

const id = () => new mongoose.Types.ObjectId();
const tenantId = id();
const employee = {
    _id: id(), role: 'operator', simpleTaskViewEnabled: true, tenantId,
    groupId: { _id: id(), name: 'مجموعة الاختبار' }
};

test('uses system-local calendar days including leap years and defaults to today', () => {
    const today = historyPeriod({}, new Date('2024-02-28T22:01:00Z'));
    expect(today.value).toBe('2024-02-29');
    expect(today.start.toISOString()).toBe('2024-02-28T22:00:00.000Z');
    const month = historyPeriod({ period: 'month', month: '2024-02' });
    expect(month.start.toISOString()).toBe('2024-01-31T22:00:00.000Z');
    expect(month.end.toISOString()).toBe('2024-02-29T21:59:59.999Z');
    expect(historyPeriod({ period: 'month', month: '2024-12' }).end.toISOString()).toBe('2024-12-31T21:59:59.999Z');
});

test.each([{ date: '2025-02-29' }, { period: 'month', month: '2026-13' }, { period: 'year' },
    { date: ['2026-01-01'] }, { month: { $ne: 0 }, period: 'month' }, { page: '-1' }, { page: '1.5' }])(
    'rejects invalid history filters %j', query => expect(historyPeriod(query)).toBeNull()
);

test('restricts history to authorized simple executors with matching tenant context', () => {
    expect(historyScope(employee, id())).toBeNull();
    expect(historyScope({ ...employee, simpleTaskViewEnabled: false }, tenantId)).toBeNull();
    expect(historyScope({ ...employee, role: 'manager' }, tenantId)).toBeNull();
    expect(historyScope({ ...employee, role: 'external' }, tenantId).operatorId).toBe(String(employee._id));
});

describe('executor history through the controller, EJS and isolated MongoDB', () => {
    let mongo;
    const app = express();
    app.set('views', path.resolve(__dirname, '..', 'views'));
    app.set('view engine', 'ejs');
    app.use((req, res, next) => {
        req.executorEmployee = employee;
        req.tenant = { _id: tenantId };
        next();
    });
    app.get('/executor-portal/history', getSimpleHistory);
    app.get('/executor-portal/api/history/:id', getSimpleHistoryDetail);
    const day = '/executor-portal/history?date=2024-02-29';
    const detail = async customId => {
        const tx = await Transaction.collection.findOne({ customId });
        return '/executor-portal/api/history/' + tx._id;
    };
    const base = {
        operatorId: String(employee._id), executorGroupId: employee.groupId._id, tenantId,
        transferType: 'vodafone', status: 'completed', amount: 100, vodafoneNumber: 'PRIVATE_PHONE',
        adminNotes: 'PRIVATE_NOTES', updatedAt: new Date('2024-03-04T22:00:00Z')
    };

    beforeAll(async () => {
        mongo = await MongoMemoryServer.create({ binary: { version: '7.0.24' }, instance: { ip: '127.0.0.1' } });
        await mongoose.connect(mongo.getUri('executor_history_test'), { autoIndex: false });
        const boundary = new Date('2024-02-28T22:00:00Z');
        await Transaction.collection.insertMany([
            { ...base, customId: 'DAY-START', completedAt: boundary, amount: 125.5,
                vodafoneNumber: '01012345678', executorSenderPhone: '09999999999' },
            { ...base, customId: 'DAY-END', completedAt: new Date('2024-02-29T21:59:59.999Z'), amount: 750,
                transferType: 'bank_account', vodafoneNumber: null, accountNumber: '0012 3456-7812',
                accountName: 'مستفيد تجريبي', serviceDetails: { bankName: 'بنك تجريبي' } },
            { ...base, customId: 'LAST-MONTH', completedAt: new Date('2024-01-31T21:59:59Z') },
            { ...base, customId: 'NEXT-MONTH', completedAt: new Date('2024-02-29T22:00:00Z') },
            { ...base, customId: 'LEGACY', updatedAt: new Date('2024-01-31T22:00:00Z') },
            { ...base, customId: 'CANCEL', status: 'rejected', cancelledAt: boundary, amount: 900,
                vodafoneNumber: '01211112222', cancellationReason: 'إلغاء تجريبي' },
            { ...base, customId: 'ADMIN-CANCEL', status: 'cancelled_by_admin', updatedAt: boundary },
            { ...base, customId: 'WORKING', status: 'accepted', executorReceivedAt: boundary,
                serviceDetails: { recipientPhone: '01022223333' } },
            { ...base, customId: 'HIDDEN-EMPLOYEE', completedAt: boundary, operatorId: String(id()) },
            { ...base, customId: 'HIDDEN-GROUP', completedAt: boundary, executorGroupId: id() },
            { ...base, customId: 'HIDDEN-TENANT', completedAt: boundary, tenantId: id() },
            { ...base, customId: 'DEPOSIT', status: 'deposit', updatedAt: boundary },
            ...Array.from({ length: 21 }, (_, i) => ({ ...base, customId: 'ROW-' + i,
                completedAt: new Date(Date.UTC(2024, 1, 15, 11, i)) }))
        ]);
    });
    test.each([
        ['day-st', 'completed', 'DAY-START'], ['٠١٠ ١٢٣٤-٥٦٧٨', 'completed', 'DAY-START'],
        ['001234567812', 'completed', 'DAY-END'], ['۲۲۲۲۳۳۳۳', 'accepted', 'WORKING'],
        ['', 'rejected', 'CANCEL'], ['', 'cancelled_by_admin', 'ADMIN-CANCEL']
    ])('filters by %s and %s before computing totals', async (q, status, expected) => {
        const res = await request(app).get(day).query({ q, status }).expect(200);
        expect(res.text.match(/class="history-row"/g)).toHaveLength(1);
        expect(res.text).toContain('>' + expected + '</bdi>');
        expect(res.text).not.toContain('875.5');
        expect(res.text).not.toContain('PRIVATE_');
    });
    test.each(['750', '09999999999', '.*', 'HIDDEN-', 'NEXT-MONTH', '<script>alert(1)</script>'])(
        'excludes unrelated values and treats %s as literal text', async q => {
            const res = await request(app).get(day).query({ q }).expect(200);
            expect(res.text).not.toContain('class="history-row"');
            expect(res.text).not.toContain('<script>alert');
        }
    );
    test.each([{ q: ['a', 'b'] }, { q: 'x'.repeat(65) }, { status: ['accepted', 'completed'] },
        { status: 'deposit' }, { status: 'constructor' }])('invalid criteria %j', async filters => {
        await request(app).get(day).query(filters).expect(400);
    });
    test('retains search and status when paging and switching period', async () => {
        const url = '/executor-portal/history?period=month&month=2024-02&q=ROW-&status=completed';
        const first = await request(app).get(url).expect(200);
        expect(first.text).toContain('q=ROW-&amp;status=completed&amp;page=2');
        expect(first.text).toContain('2,100');
        const last = await request(app).get(url + '&page=2').expect(200);
        expect(last.text.match(/class="history-row"/g)).toHaveLength(1);
        expect(last.text).toContain('q=ROW-&amp;status=completed&amp;page=1');
    });
    test('fetches a limited bank detail only on demand', async () => {
        const url = await detail('DAY-END');
        const list = await request(app).get(day).expect(200);
        expect(list.text).toContain('data-operation="' + url.split('/').pop() + '"');
        expect(list.text).not.toContain('0012 3456-7812');
        const res = await request(app).get(url).expect(200);
        expect(res.headers['cache-control']).toContain('no-store');
        expect(res.body.details).toMatchObject({ invoice: 'DAY-END', recipient: '0012 3456-7812',
            amount: 750, name: 'مستفيد تجريبي', completed: expect.any(String) });
        expect(res.text).not.toMatch(/PRIVATE_|operatorId|tenantId|executorGroupId/);
    });
    test('reveals the active recipient and masks the cancelled recipient', async () => {
        const active = await request(app).get(await detail('WORKING')).expect(200);
        expect(active.body.details.recipient).toBe('01022223333');
        const cancelled = await request(app).get(await detail('CANCEL')).expect(200);
        expect(cancelled.body.details.recipient).toMatch(/^012•+$/);
        expect(cancelled.body.details.cancellationReason).toBe('إلغاء تجريبي');
        expect(cancelled.text).not.toContain('01211112222');
    });
    test.each(['HIDDEN-EMPLOYEE', 'HIDDEN-GROUP', 'HIDDEN-TENANT', 'DEPOSIT'])(
        'does not return details for %s', async invoice => {
            await request(app).get(await detail(invoice)).expect(404);
        }
    );
    test('handles missing permissions and malformed identifiers', async () => {
        await request(app).get('/executor-portal/api/history/invalid').expect(404);
        await request(express().get('/history/:id', getSimpleHistoryDetail)).get('/history/' + id()).expect(403);
    });
    afterAll(async () => {
        await mongoose.disconnect();
        await mongo?.stop();
    });
    test('a day includes only own activity, ordered by event time, and sums only successful rows', async () => {
        const res = await request(app).get('/executor-portal/history?date=2024-02-29&operatorId=other').expect(200);
        expect(res.headers['cache-control']).toContain('no-store');
        expect(res.text).toContain('875.5');
        expect(res.text).toContain('WORKING');
        expect(res.text).toContain('ADMIN-CANCEL');
        expect(res.text).toContain('DAY-START');
        expect(res.text.indexOf('DAY-END')).toBeLessThan(res.text.indexOf('DAY-START'));
        expect(res.text).not.toMatch(/HIDDEN-|PRIVATE_|LEGACY|LAST-MONTH|NEXT-MONTH|DEPOSIT/);
        expect(res.text.match(/class="history-row"/g)).toHaveLength(5);
    });
    test('month navigation retains the month and totals across pages without duplicates', async () => {
        const url = '/executor-portal/history?period=month&month=2024-02';
        const first = await request(app).get(url).expect(200);
        const second = await request(app).get(url + '&page=2').expect(200);
        expect(first.text).toContain('month=2024-02&amp;page=2');
        expect(first.text.match(/class="history-row"/g)).toHaveLength(20);
        expect(second.text.match(/class="history-row"/g)).toHaveLength(7);
        expect(second.text).toContain('LEGACY');
        for (const page of [first, second]) {
            expect(page.text).toContain('3,075.5');
            expect(page.text).not.toMatch(/HIDDEN-|LAST-MONTH|NEXT-MONTH|PRIVATE_/);
        }
        const ids = (first.text + second.text).match(/ROW-\d+/g);
        expect(new Set(ids).size).toBe(21);
        await request(app).get(url + '&page=3').expect(404);
    });
    test('zero activity and malformed dates are handled separately', async () => {
        const response = await request(app).get('/executor-portal/history?date=2024-01-02').expect(200);
        expect(response.text).toContain('لا توجد عمليات في هذا اليوم');
        await request(app).get('/executor-portal/history?date=2024-02-31').expect(400);
    });
});
