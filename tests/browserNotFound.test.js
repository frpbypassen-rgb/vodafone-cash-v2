'use strict';

const path = require('node:path');
const express = require('express');
const request = require('supertest');
const { renderBrowserNotFound, notFoundHandler } = require('../middlewares/errorHandler');

const app = express();
app.set('views', path.join(__dirname, '..', 'views'));
app.set('view engine', 'ejs');
// The agent router has its own existing machine-readable fallback.
app.use('/agent-portal', renderBrowserNotFound, (_req, res) =>
    res.status(404).json({ success: false, code: 'AGENT_ROUTE_NOT_FOUND' }));
app.use(renderBrowserNotFound, notFoundHandler);

test.each(['/', '/client', '/executor-portal', '/agent-portal'])('browser 404 returns to %s', async home => {
    const url = home.replace(/\/$/, '') + '/missing?reference=private-value';
    const result = await request(app).get(url).set('Accept', 'text/html');
    expect(result.status).toBe(404);
    expect(result.type).toBe('text/html');
    expect(result.text).toContain('href="' + home + '"');
    expect(result.text).toContain('prefers-reduced-motion');
    expect(result.text).not.toContain('private-value');
});

test.each([
    ['/api/v1/merchant/missing', 'text/html'], ['/client/api/missing', 'text/html'],
    ['/missing', 'application/json'], ['/missing', '*/*'], ['/images/missing.png', 'text/html']
])('preserves the existing non-page response for %s (%s)', async (url, accept) => {
    const res = await request(app).get(url).set('Accept', accept);
    expect(res.status).toBe(404);
    expect(res.text).toBe('الصفحة أو المسار غير موجود (404)');
});

test('agent programmatic clients still receive their JSON contract', async () => {
    const res = await request(app).get('/agent-portal/missing').set('Accept', 'application/json');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('AGENT_ROUTE_NOT_FOUND');
});

test('XHR and POST do not receive the navigation page', async () => {
    const xhr = await request(app).get('/missing').set('X-Requested-With', 'XMLHttpRequest').set('Accept', 'text/html');
    const post = await request(app).post('/missing').set('Accept', 'text/html');
    for (const res of [xhr, post]) {
        expect(res.status).toBe(404);
        expect(res.text).not.toContain('<html');
    }
});
