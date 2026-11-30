'use strict';

const { readFileSync } = require('node:fs');
const { randomUUID, randomInt } = require('node:crypto');
const assert = require('node:assert/strict');

async function main() {
    const environment = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    const values = Object.fromEntries(environment.values.map(item => [item.key, item.value]));
    const base = new URL(values.baseUrl);
    assert.equal(base.hostname, '127.0.0.1');
    assert.equal(base.protocol, 'http:');
    assert.equal(base.pathname, '/api/v1/merchant');
    assert.ok(Number(base.port) >= 4000 && values.apiKey);
    const run = randomUUID();
    async function request(endpoint, { body, id, key = values.apiKey } = {}) {
        const response = await fetch(base.href + endpoint, {
            method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
            headers: { 'x-api-key': key, ...(body && { 'Content-Type': 'application/json' }), ...(id && { 'Idempotency-Key': id }) },
            ...(body && { body: JSON.stringify(body) })
        });
        const result = await response.json();
        return { http: response.status, result, replayed: response.headers.get('Idempotency-Replayed') };
    }
    assert.equal((await request('/balance', { key: 'unknown-test-key' })).http, 401);
    async function balance() {
        const { result, http } = await request('/balance');
        assert.equal(http, 200);
        assert.equal(result.data.merchant_name, 'Local Sandbox');
        assert.ok(Number.isFinite(result.data.balance));
        return result.data.balance;
    }
    const initial = await balance();
    const rates = await request('/rates');
    assert.equal(rates.http, 200);
    const services = ['bank_account', 'post_account', 'post_card', 'vodafone', 'sefa_niger', 'bankak_sudan'];
    for (const key of services) assert.ok(rates.result.data.service_rates[key] > 0);
    let expected = initial;
    const invoices = new Set();
    const target = '010' + String(randomInt(100000000)).padStart(8, '0');
    for (const [i, service] of services.entries()) {
        const body = { transfer_type: service, target_number: target, amount: 1000 + i * 100 };
        if (service === 'bank_account') body.bank_code = 'nbe';
        const id = run + '-' + i;
        const sent = await request('/transfer', { id, body });
        assert.equal(sent.http, 200, service + ': ' + (sent.result.code || sent.result.message));
        const row = sent.result.data;
        assert.ok(row.invoice_number && !invoices.has(row.invoice_number));
        invoices.add(row.invoice_number);
        assert.equal(row.status, 'pending');
        assert.ok(row.cost_lyd > 0);
        assert.equal(row.cost_lyd, Number((body.amount / Number(rates.result.data.service_rates[service])).toFixed(3)));
        expected -= row.cost_lyd;
        const status = await request('/status/' + encodeURIComponent(row.invoice_number));
        assert.equal(status.http, 200);
        assert.equal(status.result.data.reference_id, row.invoice_number);
        assert.equal(status.result.data.status, row.status);
        assert.equal(status.result.data.amount_egp, body.amount);
        const replay = await request('/transfer', { id, body });
        assert.equal(replay.http, 200);
        assert.equal(replay.replayed, 'true');
        assert.equal(replay.result.data.invoice_number, row.invoice_number);
        const conflict = await request('/transfer', { id, body: { ...body, amount: body.amount + 50 } });
        assert.equal(conflict.http, 409);
        assert.ok(Math.abs((await balance()) - expected) < 0.006);
        console.log(service, row.invoice_number, row.status, 'STATUS_OK REPLAY_OK CONFLICT_REJECTED SINGLE_DEBIT_OK');
    }
    const invalid = await request('/transfer', { id: run + '-invalid', body: {
        transfer_type: 'bank_account', bank_code: 'nbe', target_number: '000', amount: 1000
    } });
    assert.equal(invalid.http, 400);
    assert.equal((await request('/status/LOCAL-MISSING-' + run)).http, 404);
    const final = await balance();
    assert.ok(Math.abs(final - expected) < 0.006);
    console.log(JSON.stringify({ verified: true, openingBalance: initial, closingBalance: final, invoices: invoices.size,
        invalidKey: 401, invalidRecipient: 400, unknownInvoice: 404 }));
}

main().catch(err => { console.error(err.message); process.exitCode = 1; });
