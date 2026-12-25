'use strict';

(() => {
    const money = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

    function renderDetails(panel, data) {
        const fields = [
            ['رقم العملية', data.invoice, 'ltr'],
            ['الحالة', data.status],
            ['رقم المستفيد', data.recipient || 'غير متوفر', 'ltr'],
            ['اسم المستفيد', data.name],
            ['الخدمة', data.service],
            ['المبلغ', money.format(data.amount) + ' ج.م'],
            ['البنك', data.bank],
            ['تاريخ الإنشاء', data.created],
            ['وقت الاستلام', data.received],
            ['وقت الإكمال', data.completed],
            ['وقت الإلغاء', data.cancelled],
            ['رقم الإلغاء', data.cancellationNumber, 'ltr'],
            ['سبب الإلغاء', data.cancellationReason]
        ];
        const list = document.createElement('dl');
        for (const [label, value, direction] of fields) {
            if (!value) continue;
            const group = document.createElement('div');
            const term = document.createElement('dt');
            const description = document.createElement('dd');
            term.textContent = label;
            const text = document.createElement('bdi');
            text.dir = direction || 'auto';
            text.textContent = value;
            description.append(text);
            group.append(term, description);
            list.append(group);
        }
        panel.replaceChildren(list);
    }

    for (const operation of document.querySelectorAll('.history-operation')) {
        const panel = operation.querySelector('.history-detail');
        let pending = false;
        const load = async () => {
            if (!operation.open || pending) return;
            pending = true;
            panel.textContent = 'جار تحميل التفاصيل…';
            try {
                const response = await executorApiFetch('/executor-portal/api/history/' +
                    encodeURIComponent(operation.dataset.operation), { cache: 'no-store' });
                const { details } = await readExecutorApiResponse(response);
                if (operation.open) renderDetails(panel, details);
            } catch {
                if (!operation.open) return;
                const retry = document.createElement('button');
                retry.type = 'button';
                retry.textContent = 'إعادة المحاولة';
                retry.addEventListener('click', load);
                panel.replaceChildren('تعذر عرض تفاصيل العملية. ', retry);
            } finally {
                pending = false;
            }
        };
        operation.addEventListener('toggle', () => {
            if (operation.open) load();
            else panel.replaceChildren();
        });
    }
})();
