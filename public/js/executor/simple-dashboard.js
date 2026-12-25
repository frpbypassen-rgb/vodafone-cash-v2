(function () {
    'use strict';

    const byId = (id) => document.getElementById(id);
    const tasksElement = byId('simpleTasks');
    const messageElement = byId('simpleMessage');
    const completeDialog = byId('simpleCompleteDialog');
    const cancelDialog = byId('simpleCancelDialog');
    let tasks = [];
    let selectedTask = null;
    let busy = false;
    let pollTimer = null;
    let pollSeconds = 12;
    let messageTimer = null;
    let refreshVersion = 0;
    let renderAfterClose = false;
    let renderedTasks = null;
    let totalToday = '—';
    const toggleTotal = byId('simpleToggleTotal');

    function displayTotal() {
        const hidden = toggleTotal.getAttribute('aria-pressed') === 'true';
        byId('simpleCompletedAmount').textContent = hidden ? '••••' : totalToday;
        toggleTotal.setAttribute('aria-label', hidden ? 'إظهار الإجمالي' : 'إخفاء الإجمالي');
        toggleTotal.replaceChildren(icon(hidden ? 'eye-off' : 'eye'));
    }

    toggleTotal.addEventListener('click', () => {
        toggleTotal.setAttribute('aria-pressed', String(toggleTotal.getAttribute('aria-pressed') !== 'true'));
        displayTotal();
    });

    const numberText = (value) => Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
    const amountText = (value) => String(Number(value || 0));
    const isBank = (task) =>
        ['bank_account', 'bank_transfer'].includes(String(task.transferType || '').toLowerCase());
    const taskLabel = (task) =>
        ({
            vodafone: 'فودافون كاش',
            bank_account: 'تحويل بنكي',
            bank_transfer: 'تحويل بنكي',
            post_account: 'حساب بريدي',
            post_card: 'بطاقة بريدية',
            sefa_niger: 'سيفا النيجر',
        })[task.transferType] || 'عملية تنفيذ';

    function notify(message, error = false) {
        const panel = document.querySelector('.simple-dialog[open] .simple-feedback') || messageElement;
        window.clearTimeout(messageTimer);
        messageElement.hidden = true;
        panel.textContent = message;
        panel.classList.toggle('is-error', error);
        panel.hidden = false;
        if (panel !== messageElement) {
            panel.scrollIntoView({ block: 'nearest' });
            return;
        }
        messageTimer = window.setTimeout(() => { panel.hidden = true; }, 4500);
    }

    function element(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = String(text);
        return node;
    }

    function button(className, label, action, disabled = false) {
        const node = element('button', className, label);
        node.type = 'button';
        node.disabled = disabled;
        if (action) node.addEventListener('click', action);
        return node;
    }

    function icon(name) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        const use = document.createElementNS(svg.namespaceURI, 'use');
        svg.classList.add('simple-icon');
        svg.setAttribute('aria-hidden', 'true');
        use.setAttribute('href', '#simple-' + name);
        svg.append(use);
        return svg;
    }

    function iconButton(className, label, action, symbol, disabled) {
        const control = button(className, label, action, disabled);
        control.prepend(icon(symbol));
        return control;
    }

    function copyField(label, value, control, unit) {
        const field = element('div', 'simple-value');
        const line = element('div');
        const number = element('strong', '', value);
        number.dir = 'ltr';
        control.setAttribute('aria-label', control.textContent);
        control.title = control.textContent;
        control.replaceChildren(icon('copy'));
        line.append(number);
        if (unit) line.append(element('small', '', unit));
        line.append(control);
        field.append(element('span', '', label), line);
        return field;
    }

    async function copyText(value, label) {
        if (!value) return;
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(value);
            } else {
                const temp = element('textarea');
                temp.value = value;
                temp.setAttribute('readonly', '');
                temp.style.position = 'fixed';
                temp.style.opacity = '0';
                document.body.appendChild(temp);
                temp.select();
                const copied = document.execCommand('copy');
                temp.remove();
                if (!copied) throw new Error('COPY_FAILED');
            }
            notify(`تم نسخ ${label}.`);
        } catch (_) {
            notify('تعذر النسخ. اسمح بالوصول للحافظة ثم أعد المحاولة.', true);
        }
    }

    function fullOperationText(task) {
        return [
            `رقم العملية: ${task.customId || task._id}`,
            `الخدمة: ${taskLabel(task)}`,
            `رقم المستفيد: ${task.recipientNumber}`,
            `القيمة: ${amountText(task.amount)} ج.م`,
            task.accountName ? `اسم المستفيد: ${task.accountName}` : null,
            task.bankName ? `البنك: ${task.bankName}` : null,
            task.notes ? `ملاحظات: ${task.notes}` : null,
        ]
            .filter(Boolean)
            .join('\n');
    }

    function shareOperation(task) {
        const message = encodeURIComponent(fullOperationText(task));
        window.open(`https://wa.me/?text=${message}`, '_blank', 'noopener,noreferrer');
    }

    function taskCard(task) {
        const owned = task.status === 'accepted' && task.isOwnedByCurrentExecutor === true;
        const revealed = owned && task.recipientRevealed === true && Boolean(task.recipientNumber);
        const card = element('article', `simple-task${owned ? ' is-active' : ''}`);
        const top = element('div', 'simple-task-top');
        const service = isBank(task) ? 'landmark' : task.transferType === 'vodafone' ? 'wallet' : 'wallet-cards';
        const symbol = element('span', 'simple-service ' + service);
        symbol.append(icon(service));
        const identity = element('div', 'simple-identity');
        identity.append(
            element('h2', 'simple-task-type', taskLabel(task)),
            element('bdi', 'simple-task-id', task.customId || task._id)
        );
        top.append(symbol, identity, element('span', 'simple-task-state', owned ? 'قيد التنفيذ' : task.routingStateLabel || 'واردة'));
        const data = element('div', 'simple-task-data simple-copy-actions');
        const recipient = revealed ? task.recipientNumber : `${task.recipientPrefix || '•••'}•••••••`;
        if (String(recipient).length > 11 || numberText(task.amount).length > 8) data.classList.add('is-long');
        data.append(
            copyField(isBank(task) ? 'رقم الحساب' : 'رقم المستفيد', recipient,
                button('simple-copy-number', 'نسخ الرقم', () => copyText(task.recipientNumber, 'الرقم'), !revealed)),
            copyField('المبلغ', numberText(task.amount),
                button('simple-copy-value', 'نسخ القيمة', () => copyText(amountText(task.amount), 'القيمة')), 'ج.م')
        );
        card.append(top, data);
        if (task.bankName && revealed) card.append(element('p', 'simple-task-note', task.bankName));
        if (task.accountName && revealed) card.append(element('p', 'simple-task-note', task.accountName));
        if (task.notes && revealed) card.append(element('p', 'simple-task-note', task.notes));
        card.append(element('div', 'simple-tear'));
        const actions = element('div', 'simple-main-actions');
        if (owned) {
            actions.append(
                iconButton('simple-success', 'نجاح العملية', () => openComplete(task), 'circle-check'),
                iconButton('simple-danger', 'إلغاء العملية', () => openCancel(task), 'x')
            );
        } else if (task.status === 'processing') {
            const assignedElsewhere = Boolean(task.assignedExecutorId && !task.isAssignedToCurrentExecutor);
            actions.append(
                iconButton(
                    'simple-accept',
                    assignedElsewhere ? 'موجّهة لمنفذ آخر' : 'استلام العملية',
                    () => acceptTask(task),
                    'arrow-down-left',
                    assignedElsewhere || busy
                )
            );
        }
        const share = iconButton('simple-share', 'مشاركة العملية', () => shareOperation(task), 'share-2', !revealed);
        card.append(actions, share);
        return card;
    }

    function render() {
        renderAfterClose = false;
        // Avoid interrupting a tap or moving keyboard focus on unchanged polls.
        const snapshot = busy ? null : JSON.stringify(tasks);
        if (snapshot !== null && snapshot === renderedTasks) return;
        renderedTasks = snapshot;
        const ordered = [...tasks].sort(
            (a, b) => Number(b.isOwnedByCurrentExecutor) - Number(a.isOwnedByCurrentExecutor)
        );
        tasksElement.replaceChildren(
            ...(ordered.length
                ? ordered.map(taskCard)
                : [element('p', 'simple-empty', 'لا توجد عمليات واردة الآن. ستظهر هنا عند وصولها.')])
        );
        tasksElement.setAttribute('aria-busy', 'false');
        tasksElement.classList.toggle('single', ordered.length === 1);
    }

    async function refresh() {
        if (document.hidden || busy) return;
        const version = ++refreshVersion;
        try {
            const response = await executorApiFetch('/executor-portal/api/live-tasks?lite=1');
            const data = await readExecutorApiResponse(response);
            if (version !== refreshVersion || busy) return;
            if (data.simpleTaskViewEnabled !== true) {
                window.location.replace('/executor-portal/dashboard');
                return;
            }
            tasks = Array.isArray(data.tasks) ? data.tasks : [];
            byId('simpleCompletedCount').textContent = numberText(data.completedTodaySummary?.count);
            totalToday = numberText(data.completedTodaySummary?.amount);
            displayTotal();
            const interval = Number(data.pollIntervalSeconds);
            if (interval >= 5 && interval <= 30) pollSeconds = interval;
            byId('simpleConnection').textContent = 'متصل';
            byId('simpleConnection').className = 'simple-connection is-online';
            renderAfterClose = completeDialog.open || cancelDialog.open;
            if (!renderAfterClose) render();
        } catch (error) {
            if (version !== refreshVersion || busy) return;
            byId('simpleConnection').textContent = 'تعذر التحديث';
            byId('simpleConnection').className = 'simple-connection is-offline';
            tasksElement.setAttribute('aria-busy', 'false');
            notify(error.message || 'تعذر تحديث العمليات.', true);
        } finally {
            if (version === refreshVersion) {
                window.clearTimeout(pollTimer);
                pollTimer = window.setTimeout(refresh, pollSeconds * 1000);
            }
        }
    }

    async function postAction(url, body) {
        const response = await executorApiFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        return readExecutorApiResponse(response);
    }

    async function acceptTask(task) {
        if (busy) return;
        busy = true;
        render();
        try {
            await postAction(`/executor-portal/api/accept-task/${encodeURIComponent(task._id)}`, {});
            notify('تم استلام العملية. راجع بياناتها قبل التنفيذ.');
        } catch (error) {
            notify(`${error.message} تحقّق من حالة العملية قبل إعادة المحاولة.`, true);
        } finally {
            busy = false;
            await refresh();
        }
    }

    function openComplete(task) {
        if (busy) return;
        selectedTask = task;
        byId('simpleCompleteTask').textContent =
            `العملية ${task.customId || task._id} · ${numberText(task.amount)} ج.م`;
        const bank = isBank(task);
        const numberInput = byId('simpleExecutionNumber');
        numberInput.value = '';
        numberInput.hidden = bank;
        numberInput.labels[0].hidden = bank;
        completeDialog.querySelector('.simple-or').hidden = bank;
        byId('simpleProofInput').value = '';
        byId('simpleProofName').textContent = 'لم تُختر صورة';
        byId('simpleProofHint').textContent = bank
            ? 'صورة إثبات التحويل البنكي مطلوبة.'
            : 'أرفق صورة التنفيذ أو أدخل رقم المنفذ.';
        completeDialog.showModal();
    }

    function openCancel(task) {
        if (busy) return;
        selectedTask = task;
        byId('simpleCancelTask').textContent = `العملية ${task.customId || task._id}`;
        byId('simpleCancelReason').value = '';
        byId('simpleOtherReason').value = '';
        byId('simpleOtherReason').hidden = true;
        cancelDialog.showModal();
    }

    function readImage(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error('تعذر قراءة الصورة.'));
            reader.readAsDataURL(file);
        });
    }

    async function completeTask() {
        if (busy || !selectedTask) return;
        const task = selectedTask;
        const executionNumber = byId('simpleExecutionNumber').value.trim()
            .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));
        const file = byId('simpleProofInput').files[0];
        if (executionNumber && !/^[0-9]{3,11}$/.test(executionNumber)) {
            notify('رقم المنفذ يجب أن يتكون من 3 إلى 11 رقمًا.', true);
            return;
        }
        if (isBank(task) && !file) {
            notify('صورة إثبات التحويل البنكي مطلوبة.', true);
            return;
        }
        if (!file && !executionNumber) {
            notify('أرفق صورة التنفيذ أو أدخل رقم المنفذ.', true);
            return;
        }
        if (
            file &&
            (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024)
        ) {
            notify('اختر صورة JPG أو PNG أو WebP لا تتجاوز 8 ميغابايت.', true);
            return;
        }
        busy = true;
        byId('simpleConfirmComplete').disabled = true;
        try {
            const imageBase64 = file ? await readImage(file) : undefined;
            await postAction(`/executor-portal/api/complete-task/${encodeURIComponent(task._id)}`, {
                executionNumber,
                imageBase64,
            });
            tasks = tasks.filter((item) => item._id !== task._id);
            render();
            completeDialog.close();
            selectedTask = null;
            notify('تم تسجيل نجاح العملية.');
        } catch (error) {
            notify(`${error.message} تحقّق من حالة العملية قبل إعادة المحاولة.`, true);
        } finally {
            busy = false;
            byId('simpleConfirmComplete').disabled = false;
            await refresh();
        }
    }

    async function cancelTask() {
        if (busy || !selectedTask) return;
        const task = selectedTask;
        const chosen = byId('simpleCancelReason').value;
        const reason = chosen === 'other' ? byId('simpleOtherReason').value.trim() : chosen;
        if (!reason) {
            notify('اكتب سبب الإلغاء أولًا.', true);
            return;
        }
        busy = true;
        byId('simpleConfirmCancel').disabled = true;
        try {
            await postAction(`/executor-portal/api/cancel-task/${encodeURIComponent(task._id)}`, { reason });
            tasks = tasks.filter((item) => item._id !== task._id);
            render();
            cancelDialog.close();
            selectedTask = null;
            notify('تم إلغاء العملية وفق المسار المعتمد.');
        } catch (error) {
            notify(`${error.message} تحقّق من حالة العملية قبل إعادة المحاولة.`, true);
        } finally {
            busy = false;
            byId('simpleConfirmCancel').disabled = false;
            await refresh();
        }
    }

    for (const dialog of [completeDialog, cancelDialog]) {
        dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
        dialog.addEventListener('close', () => {
            dialog.querySelector('.simple-feedback').hidden = true;
            if (!busy && renderAfterClose) render();
        });
        for (const control of dialog.querySelectorAll('[data-close-dialog]')) {
            control.addEventListener('click', () => { if (!busy) dialog.close(); });
        }
    }
    byId('simpleProofInput').addEventListener('change', (event) => {
        byId('simpleProofName').textContent = event.target.files[0]?.name || 'لم تُختر صورة';
    });
    byId('simpleCancelReason').addEventListener('change', (event) => {
        byId('simpleOtherReason').hidden = event.target.value !== 'other';
    });
    byId('simpleConfirmComplete').addEventListener('click', completeTask);
    byId('simpleConfirmCancel').addEventListener('click', cancelTask);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) refresh();
    });
    window.addEventListener('online', refresh);
    window.addEventListener('offline', () => {
        byId('simpleConnection').textContent = 'غير متصل';
        byId('simpleConnection').className = 'simple-connection is-offline';
    });
    refresh();
})();
