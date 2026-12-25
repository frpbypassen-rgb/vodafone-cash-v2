'use strict';

const mongoose = require('mongoose');
const Transaction = require('../models/Transaction');
const { systemDateKey, systemDayStart, systemDayEnd, SYSTEM_TIME_ZONE } = require('../config/systemTime');
const { getExecutorServiceLabel } = require('../utils/executorServiceCatalog');
const { isSimpleExecutor } = require('../utils/executorSimpleView');
const { escapeRegex, normalizeDigits } = require('../utils/executorOperationSearch');
const { taskRecipientValue, taskRecipientPrefix } = require('../utils/executorTaskPrivacy');
const { bankLabelForTransaction } = require('../utils/egyptianBanks');

const PAGE_SIZE = 20;
const EVENTS = [
    ['completed', 'completedAt', 'updatedAt'],
    ['accepted', 'executorReceivedAt', 'createdAt'],
    ['rejected', 'cancelledAt', 'updatedAt'],
    ['cancelled_by_admin', 'cancelledAt', 'updatedAt']
];
const STATUS_LABELS = {
    accepted: 'قيد التنفيذ', completed: 'مكتملة', rejected: 'ملغاة', cancelled_by_admin: 'ألغتها الإدارة'
};
const dateFormat = new Intl.DateTimeFormat('ar-LY-u-nu-latn', {
    timeZone: SYSTEM_TIME_ZONE, day: 'numeric', month: 'long', year: 'numeric'
});
const monthFormat = new Intl.DateTimeFormat('ar-LY-u-nu-latn', {
    timeZone: SYSTEM_TIME_ZONE, month: 'long', year: 'numeric'
});
const clock = new Intl.DateTimeFormat('ar-LY-u-nu-latn', {
    timeZone: SYSTEM_TIME_ZONE, hour: '2-digit', minute: '2-digit', hour12: true
});

function historyPeriod(query = {}, now = new Date()) {
    const today = systemDateKey(now);
    const period = query.period ?? 'day';
    const monthly = period === 'month';
    const value = monthly ? query.month ?? today.slice(0, 7) : query.date ?? today;
    const page = query.page ?? '1';
    const status = query.status ?? '';
    const q = query.q ?? '';
    if (typeof status !== 'string' || (status && !Object.hasOwn(STATUS_LABELS, status)) ||
        typeof q !== 'string' || q.length > 64 || /[\x00-\x1f\x7f]/.test(q)) return null;
    if (!['day', 'month'].includes(period) || typeof value !== 'string' ||
        !(monthly ? /^[1-9]\d{3}-\d{2}$/ : /^[1-9]\d{3}-\d{2}-\d{2}$/).test(value) ||
        typeof page !== 'string' || !/^[1-9]\d{0,6}$/.test(page)) return null;
    const first = monthly ? value + '-01' : value;
    const start = systemDayStart(first);
    if (!start) return null;
    const lastDay = new Date(Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)), 0)).getUTCDate();
    const end = systemDayEnd(monthly ? value + '-' + lastDay : value);
    if (!end) return null;
    return {
        period, value, today, page: Number(page), start, end, status, q: normalizeDigits(q).trim(),
        title: (monthly ? monthFormat : dateFormat).format(start),
        day: monthly ? (today.startsWith(value + '-') ? today : first) : value,
        month: value.slice(0, 7)
    };
}

function historyScope(emp, tenantId) {
    if (!isSimpleExecutor(emp)) return null;
    const group = emp.groupId._id || emp.groupId;
    const tenants = [tenantId, emp.tenantId, emp.groupId.tenantId].filter(Boolean).map(id => String(id._id || id));
    if (![emp._id, group, ...tenants].every(id => mongoose.isObjectIdOrHexString(id)) ||
        new Set(tenants).size > 1) return null;
    const groupId = new mongoose.Types.ObjectId(String(group));
    return {
        operatorId: String(emp._id),
        tenantId: tenants.length ? new mongoose.Types.ObjectId(tenants[0]) : null,
        $or: [{ executorGroupId: groupId }, { managerGroupId: groupId }]
    };
}

function recipientOrInvoice(value) {
    // Do not use the full report search: it includes amounts and sender numbers.
    const reference = new RegExp(escapeRegex(value), 'i');
    const digits = value.replace(/[\s()+-]/g, '');
    const recipient = /^\d+$/.test(digits)
        ? new RegExp(digits.split('').join('[\\s()+-]*'))
        : reference;
    return { $or: [
        { customId: reference }, { vodafoneNumber: recipient }, { accountNumber: recipient },
        { 'serviceDetails.recipientPhone': recipient }, { canonicalRecipient: recipient }
    ] };
}

async function loadSimpleHistory(scope, selection) {
    const range = { $gte: selection.start, $lte: selection.end };
    const events = EVENTS.filter(([status]) => !selection.status || status === selection.status);
    const conditions = [scope, { $or: events.flatMap(([status, field, fallback]) => [
        { status, [field]: range },
        { status, [field]: null, [fallback]: range }
    ]) }];
    if (selection.q) conditions.push(recipientOrInvoice(selection.q));
    const [result] = await Transaction.aggregate([
        { $match: { $and: conditions } },
        { $project: {
            customId: 1, amount: 1, transferType: 1, status: 1,
            eventAt: { $switch: { branches: events.map(([status, field, fallback]) => ({
                case: { $eq: ['$status', status] }, then: { $ifNull: ['$' + field, '$' + fallback] }
            })), default: null } }
        } },
        { $facet: {
            rows: [{ $sort: { eventAt: -1, _id: -1 } }, { $skip: (selection.page - 1) * PAGE_SIZE }, { $limit: PAGE_SIZE }],
            summary: [{ $group: {
                _id: null, total: { $sum: 1 },
                completed: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
                amount: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, '$amount', 0] } }
            } }]
        } }
    ]).option({ maxTimeMS: 8000 });
    const summary = result.summary[0] || { total: 0, completed: 0, amount: 0 };
    const days = [];
    for (const row of result.rows) {
        const day = dateFormat.format(row.eventAt);
        if (days.at(-1)?.day !== day) days.push({ day, rows: [] });
        days.at(-1).rows.push({
            id: String(row._id), invoice: row.customId, amount: row.amount, status: row.status,
            service: getExecutorServiceLabel(row.transferType), time: clock.format(row.eventAt)
        });
    }
    return { days, summary, pageCount: Math.max(1, Math.ceil(summary.total / PAGE_SIZE)) };
}

async function loadSimpleHistoryDetail(scope, id) {
    if (typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id)) return null;
    const tx = await Transaction.findOne({ ...scope, _id: id, status: { $in: Object.keys(STATUS_LABELS) } })
        .select('customId amount status transferType vodafoneNumber accountNumber accountName serviceDetails.recipientPhone ' +
            'serviceDetails.bankName serviceDetails.bankCode assignedExecutorId createdAt executorReceivedAt ' +
            'completedAt cancelledAt updatedAt cancellationNumber cancellationReason')
        .maxTimeMS(5000).lean();
    if (!tx || (tx.status === 'accepted' && tx.assignedExecutorId && tx.assignedExecutorId !== scope.operatorId)) return null;
    const cancelled = ['rejected', 'cancelled_by_admin'].includes(tx.status);
    const recipient = taskRecipientValue(tx);
    const stamp = date => date ? dateFormat.format(date) + ' · ' + clock.format(date) : null;
    return {
        invoice: tx.customId, amount: tx.amount, service: getExecutorServiceLabel(tx.transferType),
        status: STATUS_LABELS[tx.status],
        recipient: cancelled && recipient ? taskRecipientPrefix(recipient) + '•••••••' : recipient,
        name: cancelled ? null : tx.accountName,
        bank: bankLabelForTransaction(tx),
        created: stamp(tx.createdAt), received: stamp(tx.executorReceivedAt),
        completed: tx.status === 'completed' ? stamp(tx.completedAt || tx.updatedAt) : null,
        cancelled: cancelled ? stamp(tx.cancelledAt || tx.updatedAt) : null,
        cancellationNumber: cancelled ? tx.cancellationNumber : null,
        cancellationReason: cancelled ? tx.cancellationReason : null
    };
}

module.exports = { historyPeriod, historyScope, loadSimpleHistory, loadSimpleHistoryDetail, STATUS_LABELS };
