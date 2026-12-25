const Employee = require('../models/Employee');
const {
    historyPeriod, historyScope, loadSimpleHistory, loadSimpleHistoryDetail, STATUS_LABELS
} = require('../services/executorSimpleHistoryService');

exports.getSimpleHistory = async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.set('Referrer-Policy', 'no-referrer');
    const emp = req.executorEmployee;
    const scope = historyScope(emp, req.tenant?._id);
    if (!scope) return res.status(403).send('سجل التنفيذ المبسّط غير متاح لهذا الحساب.');
    const period = historyPeriod(req.query);
    if (!period) return res.status(400).send('راجع التاريخ والحالة ونص البحث ورقم الصفحة ثم أعد المحاولة.');
    try {
        const history = await loadSimpleHistory(scope, period);
        if (period.page > history.pageCount) return res.status(404).send('الصفحة المطلوبة غير موجودة في السجل.');
        return res.render('executor/history-simple', { emp, period, history, statusLabels: STATUS_LABELS });
    } catch {
        return res.status(503).send('تعذر تحميل سجل العمليات. أعد المحاولة بعد قليل.');
    }
};

exports.getSimpleHistoryDetail = async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const scope = historyScope(req.executorEmployee, req.tenant?._id);
    if (!scope) return res.status(403).json({ success: false, error: 'غير مصرح بعرض هذا السجل.' });
    try {
        const details = await loadSimpleHistoryDetail(scope, req.params.id);
        if (!details) return res.status(404).json({ success: false, error: 'العملية غير موجودة في سجلك.' });
        return res.json({ success: true, details });
    } catch {
        return res.status(503).json({ success: false, error: 'تعذر تحميل تفاصيل العملية.' });
    }
};
const { snapshotCompanyBalances, workingBalanceForEmployee } = require('../services/executorBalancePoolService');

exports.getReports = async (req, res) => {
    try {
        const emp = req.executorEmployee || await Employee.findById(req.session.executorId).populate('groupId');
        if (!emp) return res.redirect('/login');
        const showMfaNotice = Boolean(req.session.showMfaEnableNotice);
        delete req.session.showMfaEnableNotice;
        const companyBalances = ['manager', 'accountant'].includes(emp.role)
            ? await snapshotCompanyBalances(emp.groupId).catch(() => null)
            : null;
        const workingBalance = emp.role === 'external'
            ? await workingBalanceForEmployee(emp).catch(() => null)
            : null;
        return res.render('executor/reports', { emp, showMfaNotice, companyBalances, workingBalance });
    } catch {
        res.redirect('/executor-portal/dashboard');
    }
};
