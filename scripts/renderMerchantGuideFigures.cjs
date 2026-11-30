'use strict';

// Capture selected fields from the real company form with local, synthetic examples.
const path = require('node:path');
const fs = require('node:fs/promises');
const express = require('express');
const ejs = require('ejs');
const { EGYPTIAN_BANKS } = require('../utils/egyptianBanks');
const { SERVICE_CATALOG } = require('../services/portalWorkspace/catalog');
const { findBrowserExecutable } = require('../services/reportPdfService');

const root = path.resolve(__dirname, '..');
const destination = path.join(root, 'docs', 'merchant-guide');
const form = path.join(root, 'views', 'portal', 'partials', 'company_transfer_form.ejs');
const sheetStyle = `
    * { box-sizing:border-box } body { margin:0; font:21px Tahoma,Arial,sans-serif; color:#163545 }
    #sheet { width:940px; padding:26px; background:#edf5f4; display:grid; gap:16px; grid-template-columns:1fr 1fr }
    #sheet h2 { grid-column:1/-1; font-size:23px; margin:0; color:#143e4a }
    #sheet label { display:flex; flex-direction:column; gap:8px; background:white; border:1px solid #bed2d3;
      border-radius:12px; padding:14px 18px; min-width:0; color:#35545d; font-size:17px }
    #sheet input, #sheet select { width:100%; background:white; color:#18374c; border:1px solid #b5c8cf;
      border-radius:7px; font:600 20px Tahoma,Arial,sans-serif; padding:7px 10px }
    #sheet small, #sheet em, #sheet .bw-currency-flag { display:none }
    #sheet .bw-input-affix { display:flex; align-items:center; gap:8px } #sheet b { font-size:14px;color:#22726a }
`;

async function capture(browser, origin, key, title, fields, file) {
    const page = await browser.newPage();
    try {
        await page.setViewport({width:1000,height:850,deviceScaleFactor:1.5});
        await page.goto(origin + '/' + key, { waitUntil:'load' });
        await page.waitForFunction(() => document.body.dataset.ready === 'yes');
        if (key === 'bank_account') await page.select('#transferBankMethod','account');
        for (const { id, value } of fields) {
            if (value === undefined) continue;
            const tag = await page.$eval('#' + id, element => element.tagName);
            if (tag === 'SELECT') await page.select('#' + id, value);
            else await page.type('#' + id, value);
        }
        await page.evaluate((title, fields) => {
            const sheet = document.createElement('section');
            sheet.id = 'sheet';
            const heading = document.createElement('h2');
            heading.textContent = title;
            sheet.append(heading);
            for (const {id, value} of fields) {
                const field = document.getElementById(id);
                const label = field.closest('label');
                if (label.hidden || field.disabled || (value !== undefined && field.value !== value))
                    throw Error('Field does not match the selected service: ' + id);
                sheet.append(label);
            }
            document.body.replaceChildren(sheet);
        }, title, fields);
        await (await page.waitForSelector('#sheet')).screenshot({path:path.join(destination,file)});
    } finally {
        await page.close();
    }
}

async function main() {
    const app = express();
    app.use('/js', express.static(path.join(root,'public','js')));
    app.get('/:key', async (req,res,next) => {
        try {
            const service = SERVICE_CATALOG.find(item => item.key === req.params.key);
            if (!service) return res.sendStatus(404);
            const html = await ejs.renderFile(form, { workspace:{isCompany:true,permissions:{canViewBalance:true}},
                isolatedService:service, egyptianBanks:EGYPTIAN_BANKS });
            const config = {workspaceType:'company',selectedService:service.key,services:[{...service,rate:5}]};
            res.type('html').send(`<!doctype html><html dir="rtl" lang="ar" data-portal="company"><meta charset="utf-8">
              <style>${sheetStyle}</style><body>${html}<script>window.businessPortal=${JSON.stringify(config)}</script>
              <script type="module">import '/js/portal-workspace/services.js';document.body.dataset.ready='yes'</script></body></html>`);
        } catch (error) { next(error); }
    });
    const server = app.listen(0,'127.0.0.1');
    await new Promise((resolve,reject) => {server.once('listening',resolve);server.once('error',reject);});
    let browser;
    try {
        await fs.mkdir(destination,{recursive:true});
        const puppeteer = (await import('puppeteer')).default;
        browser = await puppeteer.launch({headless:true,pipe:true,executablePath:await findBrowserExecutable()});
        const origin = 'http://127.0.0.1:' + server.address().port;
        await capture(browser,origin,'bank_account','التحويل إلى حساب بنكي محلي',[
            {id:'transferBankMethod',value:'account'},{id:'transferBank',value:'bmisr'},
            {id:'transferBeneficiary',value:'مستفيد تجريبي'},{id:'transferDestination',value:'0012345678901234'},
            {id:'transferAmount',value:'2500'},{id:'transferAmountLyd'}
        ],'account-entry.png');
        await capture(browser,origin,'post_account','بريد حساب',[
            {id:'transferBeneficiary',value:'مستفيد بريد تجريبي'},{id:'transferDestination',value:'001234567890123'}
        ],'postal-account.png');
        await capture(browser,origin,'post_card','بريد بطاقة',[
            {id:'transferBeneficiary',value:'مستفيد بريد تجريبي'},{id:'transferGovernorate',value:'الجيزة'},
            {id:'transferNationalId'},{id:'transferIdentityImage'}
        ],'postal-card.png');
    } finally {
        if (browser) await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
}

main().catch(error => {console.error(error);process.exitCode=1;});
