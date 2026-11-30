'use strict';

const express = require('express');
const path = require('node:path');
const puppeteer = require('puppeteer');
const { renderBrowserNotFound } = require('../middlewares/errorHandler');

jest.setTimeout(45000);
const root = path.join(__dirname, '..');
let browser, server, url, page;

beforeAll(async () => {
    const app = express();
    app.set('views', path.join(root, 'views'));
    app.set('view engine', 'ejs');
    app.use(express.static(path.join(root, 'public')));
    app.use(renderBrowserNotFound);
    server = await new Promise(resolve => {
        const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    url = 'http://127.0.0.1:' + server.address().port + '/404';
    browser = await puppeteer.launch({ headless: true, executablePath: process.env.PUPPETEER_EXECUTABLE_PATH });
});
beforeEach(async () => { page = await browser.newPage(); });
afterEach(async () => { if (page) await page.close(); });
afterAll(async () => {
    if (browser) await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
});

// Read the gold spark from the rendered image, not from an animation flag.
function hasSpark(expected) {
    const canvas = document.querySelector('canvas');
    const scale = canvas.width / 640;
    const pixels = canvas.getContext('2d').getImageData(280 * scale, 184 * scale, 90 * scale, 76 * scale).data;
    let count = 0;
    for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] === 255 && pixels[i + 1] === 218 && pixels[i + 2] === 116) count++;
    }
    return (count > 4) === expected;
}

test('mouse and keyboard operate the high-density drawing on a real 404', async () => {
    await page.setViewport({ width: 1000, height: 720, deviceScaleFactor: 2 });
    expect((await page.goto(url)).status()).toBe(404);
    const button = await page.waitForSelector('.character-control', { visible: true });
    await page.click('.character-playback');
    expect(await page.$eval('.character-playback', b => b.getAttribute('aria-pressed'))).toBe('true');
    const bounds = await button.boundingBox();
    const y = bounds.y + bounds.height / 2;
    await page.mouse.move(bounds.x + 5, y);
    await new Promise(resolve => setTimeout(resolve, 550));
    const first = await page.$eval('canvas', c => c.toDataURL());
    await page.mouse.move(bounds.x + bounds.width - 5, y);
    await page.waitForFunction(before => document.querySelector('canvas').toDataURL() !== before, {}, first);
    expect(await page.$eval('canvas', c => c.width === Math.round(c.clientWidth * devicePixelRatio))).toBe(true);
    await page.mouse.click(bounds.x + bounds.width / 2, y);
    await page.waitForFunction(hasSpark, {}, true);
    await page.waitForFunction(hasSpark, {}, false);
    await new Promise(resolve => setTimeout(resolve, 650));
    await page.keyboard.press('Enter');
    await page.waitForFunction(hasSpark, {}, true);
    await page.keyboard.press('Tab');
    expect(await page.$eval('.home-link', a => a === document.activeElement)).toBe(true);
    expect(page.url()).toBe(url);
});

test('touch gives a steady response with reduced motion on a 3x screen', async () => {
    await page.setViewport({ width: 390, height: 780, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.goto(url);
    const button = await page.waitForSelector('.character-control', { visible: true });
    const bounds = await button.boundingBox();
    await page.touchscreen.tap(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.waitForFunction(hasSpark, {}, true);
    const pose = await page.$eval('canvas', c => c.toDataURL());
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(await page.$eval('canvas', (c, prior) => c.toDataURL() === prior, pose)).toBe(true);
    await page.waitForFunction(hasSpark, {}, false);
    expect(await page.$eval('canvas', c => c.width === Math.round(c.clientWidth * 3))).toBe(true);
});

test('the reference jump leaves the ground, lands crouched, and settles before looping', async () => {
    // Sample exact moments in the rendered animation independently of CI speed.
    await page.evaluateOnNewDocument(() => {
        const pending = [];
        window.requestAnimationFrame = fn => pending.push(fn);
        window.poseAt = time => {
            pending.splice(0).forEach(fn => fn(time));
            const c = document.querySelector('canvas');
            const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
            let top = c.height, bottom = 0, minX = c.width, maxX = 0;
            for (let i = 0; i < data.length; i += 4) {
                // The sustained amber glow tints the skin during the jump.
                // Exclude the loose copper plug lying on the ground.
                const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
                if (r <= 220 || g <= 155 || g >= 213 || b <= 98 || b >= 160 ||
                    r - g <= 30 || r - g >= 90 || data[i + 3] <= 235) continue;
                const x = (i / 4) % c.width, y = Math.floor(i / 4 / c.width);
                top = Math.min(top, y); bottom = Math.max(bottom, y);
                minX = Math.min(minX, x); maxX = Math.max(maxX, x);
            }
            const scale = 640 / c.width;
            return [top * scale, bottom * scale, (maxX - minX) * scale];
        };
    });
    await page.goto(url);
    const [idle, overhead, spread, kick, landed, standing, loop] = await page.evaluate(() =>
        [0, 700, 7500, 8420, 9000, 10700, 11200].map(window.poseAt));
    expect(overhead[0]).toBeLessThan(idle[0] - 20);
    expect(spread[1]).toBeLessThan(idle[1] - 65);
    expect(spread[2]).toBeGreaterThan(idle[2] + 65);
    expect(kick[1]).toBeLessThan(spread[1] - 10);
    expect(landed[0]).toBeGreaterThan(idle[0] + 45);
    expect(landed[1]).toBeCloseTo(idle[1], 0);
    expect(standing).toEqual(idle);
    expect(loop).toEqual(idle);
});
