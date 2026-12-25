'use strict';

const fs = require('fs');
const path = require('path');
const ejs = require('ejs');
const puppeteer = require('puppeteer');

jest.setTimeout(60000);

test.each([390, 1366])('simple executor screen accepts additional tasks, shares through WhatsApp and validates completion and cancellation (%i px)', async (width) => {
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    try {
        const page = await browser.newPage();
        const mobile = width < 600;
        const press = (selector) => mobile ? page.tap(selector) : page.click(selector);
        await page.setViewport({ width, height: 844, deviceScaleFactor: 1, hasTouch: mobile, isMobile: mobile });
        const source = fs.readFileSync(path.join(__dirname, '..', 'views', 'executor', 'dashboard-simple.ejs'), 'utf8');
        const html = ejs.render(source, {
            emp: { groupId: { name: 'منفذ تجريبي' } }, csrfToken: 'local-test-token'
        }, { filename: path.join(__dirname, '..', 'views', 'executor', 'dashboard-simple.ejs') }).replace(/<link[^>]+fonts\.googleapis\.com[^>]*>/g, '')
            .replace(/<link[^>]+fonts\.gstatic\.com[^>]*>/g, '');
        await page.setContent(html);
        expect(await page.$eval('.simple-board', node => node.textContent)).not.toContain('قائمة العمليات');
        await page.addStyleTag({ path: path.join(__dirname, '..', 'public', 'css', 'executor', 'simple-dashboard.css') });
        await page.evaluate(() => {
            window.mockRequests = [];
            window.shareCalls = [];
            window.open = (...args) => { window.shareCalls.push(args); };
            window.copiedText = '';
            window.mockTasks = [
                { _id: 'pending-1', customId: 'TEST-PENDING', status: 'processing', transferType: 'vodafone',
                    recipientNumber: '094', recipientPrefix: '094', recipientRevealed: false,
                    isOwnedByCurrentExecutor: false, amount: 125.5, notes: 'تجربة & مراجعة #2' },
                { _id: 'owned-1', customId: 'TEST-OWNED', status: 'accepted', transferType: 'vodafone',
                    recipientNumber: '0940719000', recipientPrefix: '094', recipientRevealed: true,
                    isOwnedByCurrentExecutor: true, amount: 72.25 },
                { _id: 'owned-2', customId: 'TEST-CANCEL', status: 'accepted', transferType: 'vodafone',
                    recipientNumber: '0911111111', recipientPrefix: '091', recipientRevealed: true,
                    isOwnedByCurrentExecutor: true, amount: 30 }
            ];
            Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
                writeText: async (value) => { window.copiedText = value; }
            } });
            window.fetch = async (url, options = {}) => {
                const method = options.method || 'GET';
                window.mockRequests.push({ url, method, body: options.body ? JSON.parse(options.body) : null });
                if (method === 'POST' && url.includes('/accept-task/')) {
                    const task = window.mockTasks.find((item) => item._id === url.split('/').pop());
                    task.status = 'accepted'; task.recipientNumber = '0940777000';
                    task.recipientRevealed = true; task.isOwnedByCurrentExecutor = true;
                }
                if (method === 'POST' && (url.includes('/complete-task/') || url.includes('/cancel-task/'))) {
                    window.mockTasks = window.mockTasks.filter((task) => task._id !== url.split('/').pop());
                }
                const data = method === 'GET'
                    ? { success: true, simpleTaskViewEnabled: true, tasks: window.mockTasks,
                        completedTodaySummary: { count: 4, amount: 440.5 }, pollIntervalSeconds: 12 }
                    : { success: true };
                return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
            };
        });
        await page.addScriptTag({ path: path.join(__dirname, '..', 'public', 'js', 'executor-api.js') });
        await page.addScriptTag({ path: path.join(__dirname, '..', 'public', 'js', 'executor', 'simple-dashboard.js') });
        await page.waitForFunction(() => document.querySelectorAll('.simple-task').length === 3);
        if (process.env.EXECUTOR_SIMPLE_SCREENSHOT) {
            await page.screenshot({ path: process.env.EXECUTOR_SIMPLE_SCREENSHOT, fullPage: true });
        }

        expect(await page.$eval('#simpleCompletedCount', (node) => node.textContent)).toBe('4');
        expect(await page.$eval('#simpleCompletedAmount', (node) => node.textContent)).toContain('440.5');
        expect(await page.$eval('#simpleProofInput', (node) => ({ accept: node.accept, capture: node.hasAttribute('capture') })))
            .toEqual({ accept: 'image/*', capture: false });
        expect(await page.$eval('#simpleTasks', (node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        expect(await page.$('#simpleTaskCount')).toBeNull();
        expect(await page.$eval('.simple-tasks', (node) => getComputedStyle(node).gridTemplateColumns.split(' ').length))
            .toBe(mobile ? 1 : 2);
        await press('#simpleToggleTotal');
        expect(await page.$eval('#simpleCompletedAmount', node => node.textContent)).toBe('••••');
        await page.evaluate(() => {
            window.dispatchEvent(new Event('online'));
        });
        await page.waitForFunction(() => window.mockRequests.filter(req => req.method === 'GET').length > 1);
        expect(await page.$eval('#simpleCompletedAmount', node => node.textContent)).toBe('••••');
        await press('#simpleToggleTotal');
        expect(await page.$eval('#simpleCompletedAmount', node => node.textContent)).toBe('440.5');
        const pending = await page.$('.simple-task:nth-child(3)');
        expect(await pending.$eval('.simple-copy-actions button', (node) => node.disabled)).toBe(true);
        expect(await pending.$eval('.simple-share', (node) => node.disabled)).toBe(true);
        await pending.$eval('.simple-share', (node) => node.click());
        expect(await page.evaluate(() => window.shareCalls)).toEqual([]);
        await press('.simple-task:nth-child(3) .simple-accept');
        await page.waitForFunction(() => document.querySelectorAll('.simple-task.is-active').length === 3);

        const owned = await page.$('.simple-task:nth-child(1)');
        await press('.simple-task:nth-child(1) .simple-copy-number');
        await page.waitForFunction(() => window.copiedText === '0940777000');
        await press('.simple-task:nth-child(1) .simple-copy-value');
        await page.waitForFunction(() => window.copiedText === '125.5');
        expect(await owned.$eval('.simple-share', (node) => node.textContent)).toBe('مشاركة العملية');
        await press('.simple-task:nth-child(1) .simple-share');
        const [url, target, features] = await page.evaluate(() => window.shareCalls[0]);
        const share = new URL(url);
        expect(share.origin + share.pathname).toBe('https://wa.me/');
        expect([...share.searchParams.keys()]).toEqual(['text']);
        expect(share.searchParams.get('text')).toContain('رقم المستفيد: 0940777000');
        expect(share.searchParams.get('text')).toContain('رقم العملية: TEST-PENDING');
        expect(share.searchParams.get('text')).toContain('القيمة: 125.5');
        expect(share.searchParams.get('text')).toContain('تجربة & مراجعة #2');
        expect(share.searchParams.get('text')).not.toContain('0940719000');
        expect(target).toBe('_blank');
        expect(features).toBe('noopener,noreferrer');
        expect(await page.evaluate(() => window.copiedText)).toBe('125.5');
        expect(await page.evaluate(() => window.mockRequests.filter((r) => r.method === 'POST').length)).toBe(1);
        expect(await page.$eval('#simpleTasks', (node) => node.scrollWidth <= node.clientWidth)).toBe(true);

        await press('.simple-task:nth-child(1) .simple-success');
        await press('#simpleConfirmComplete');
        expect(await page.evaluate(() => window.mockRequests.filter((request) => request.url.includes('/complete-task/')).length)).toBe(0);
        expect(await page.$eval('dialog[open] .simple-feedback', node => node.hidden)).toBe(false);
        await press('dialog[open] .simple-close');
        await press('.simple-task:nth-child(1) .simple-success');
        await press('dialog[open] .simple-secondary');
        await press('.simple-task:nth-child(1) .simple-success');
        await page.type('#simpleExecutionNumber', '١٢٣٤٥');
        await press('#simpleConfirmComplete');
        await page.waitForFunction(() => window.mockRequests.some((request) => request.url.includes('/complete-task/')));
        expect(await page.evaluate(() => window.mockRequests.find((request) => request.url.includes('/complete-task/')).body.executionNumber)).toBe('12345');

        await page.waitForFunction(() => document.querySelectorAll('.simple-task').length === 2);
        await press('.simple-task:nth-child(1) .simple-danger');
        await press('#simpleConfirmCancel');
        expect(await page.$eval('dialog[open] .simple-feedback', node => node.hidden)).toBe(false);
        await page.select('#simpleCancelReason', 'other');
        await page.waitForSelector('#simpleOtherReason', { visible: true });
        await page.type('#simpleOtherReason', 'اختبار');
        await press('dialog[open] .simple-close');
        expect(await page.evaluate(() => window.mockRequests.some(r => r.url.includes('/cancel-task/')))).toBe(false);
        await press('.simple-task:nth-child(1) .simple-danger');
        await press('dialog[open] .simple-secondary');
        await press('.simple-task:nth-child(1) .simple-danger');
        await page.select('#simpleCancelReason', 'لا توجد محفظة');
        await press('#simpleConfirmCancel');
        await page.waitForFunction(() => window.mockRequests.some((request) => request.url.includes('/cancel-task/')));
        expect(await page.evaluate(() => window.mockRequests.find((request) => request.url.includes('/cancel-task/')).body.reason)).toBe('لا توجد محفظة');

        await page.waitForFunction(() => document.querySelectorAll('.simple-task').length === 1);
        await page.evaluate((transferType) => {
            Object.assign(window.mockTasks[0], { transferType, recipientNumber: '000000000000007788',
                accountName: 'مستفيد تجريبي', bankName: 'بنك تجريبي' });
            window.dispatchEvent(new Event('online'));
        }, 'bank_account');
        await page.waitForSelector('.simple-task-data.is-long');
        await press('.simple-success');
        expect(await page.$eval('#simpleExecutionNumber', node => node.hidden)).toBe(true);
        await press('#simpleConfirmComplete');
        expect(await page.$eval('dialog[open] .simple-feedback', node => node.textContent)).toContain('صورة');
        const chooser = page.waitForFileChooser({ timeout: 4000 });
        await press('#simpleProofInput');
        const picker = await chooser;
        const image = path.join(__dirname, '..', 'public', 'css', 'executor', 'cards', 'pyramid.webp');
        await picker.accept([image]);
        await page.waitForFunction(() => document.querySelector('#simpleProofName').textContent.includes('.webp'));
        await press('#simpleConfirmComplete');
        await page.waitForSelector('.simple-empty');
        const completed = await page.evaluate(() => window.mockRequests.filter(r => r.url.includes('/complete-task/')));
        expect(completed).toHaveLength(2);
        expect(completed[1].body.imageBase64).toMatch(/^data:image\/webp;base64,/);
        expect(completed[1].body.executionNumber).toBe('');
        expect(await page.$eval('a[href$="/history"]', node => node.getAttribute('href'))).toBe('/executor-portal/history');
        expect(await page.$eval('.simple-logout', node => node.getAttribute('href'))).toBe('/executor-portal/logout');
    } finally {
        await browser.close();
    }
});
