// System tests (Phase 3, section 5.1): the whole system as a user meets it. A real Chrome
// (puppeteer-core) drives the real frontend pages, which call the real API, which uses a real
// PostgreSQL. Nothing is mocked. One student's journey through the main use cases:
//   ST-01 register (CU-01)            ST-05 book a session (CU-08)
//   ST-02 wrong password (CU-02 A1)   ST-06 see it on the dashboard (CU-11)
//   ST-03 sign in (CU-02)             ST-07 cancel it with a reason (CU-09)
//   ST-04 find a tutor and open       ST-08 sign out; the dashboard now sends
//         their calendar (CU-06, 07)        the visitor to the login page (CU-11 A1)
//
// Usage: TEST_DATABASE_URL=postgres://... npm run test:system
// WARNING: the seed empties that database. It must not be the one you develop with.
// Needs Chrome or Edge (CHROME_PATH if it is not in a standard place) and free ports 3000
// (the frontend's local API URL, frontend/js/config.js) and 5500.
// SYSTEM_SCREENSHOTS=<folder> saves a screenshot of every step (used in the Phase 3 document).
const { execFileSync } = require('child_process');
const { randomUUID } = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
// puppeteer-core is published as an ES module only: Jest loads it with require() when Node
// runs with --experimental-vm-modules (set by npm run test:system).
const puppeteer = require('puppeteer-core');

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  throw new Error('Set TEST_DATABASE_URL to an empty database that can be erased.');
}
const API_PORT = 3000;
const WEB_PORT = 5500;
const WEB = `http://localhost:${WEB_PORT}`;
// Before loading the app: dotenv never overrides a variable that is already set.
process.env.DATABASE_URL = testDatabaseUrl;
process.env.DB_SSL = 'false';
process.env.ALLOWED_EMAIL_DOMAINS = 'myuax.com,unimentor.edu';
process.env.FRONTEND_ORIGIN = WEB;

const app = require('../../src/app');
const db = require('../../src/config/db');

const BACKEND = path.join(__dirname, '..', '..');
const FRONTEND = path.join(BACKEND, '..', 'frontend');
const SOFT301 = 'd0000000-0000-0000-0000-000000000003';
const BROWSERS = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean);

const run = randomUUID().slice(0, 8);
const student = {
  firstName: 'Sofia',
  lastName: 'Systemtest',
  email: `sofia.${run}@myuax.com`,
  password: 'SystemTest2026',
};
const tutor = { id: randomUUID(), firstName: 'Ada', lastName: `Journey${run}` };
const INQUIRY = 'How are pipeline hazards resolved?';
const REASON = 'I found the answer in the course notes.';

let apiServer;
let webServer;
let browser;
let page;
let slotId;
let shot = 0;

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const http = server.listen(port, () => resolve(http));
    http.on('error', reject);
  });
}

// A throwaway tutor with one subject and one free slot three days ahead (> 2 h, > 4 h), so
// the test does not depend on the seed's slots or on the time of day it runs.
async function createTutorWithSlot() {
  await db.query(`
    INSERT INTO users (id, email, password_hash, first_name, last_name, role)
    VALUES ($1, $2, 'not-a-real-hash', $3, $4, 'TUTOR')
  `, [tutor.id, `tutor.${run}@unimentor.edu`, tutor.firstName, tutor.lastName]);
  await db.query(
    "INSERT INTO tutor_profiles (user_id, bio, meeting_url) VALUES ($1, 'Computer architecture.', 'https://meet.google.com/abc-defg-hij')",
    [tutor.id]
  );
  await db.query('INSERT INTO tutor_subjects (tutor_id, subject_id) VALUES ($1, $2)', [tutor.id, SOFT301]);
  const { rows } = await db.query(`
    INSERT INTO availability_slots (tutor_id, time_range, status)
    VALUES ($1, tstzrange(date_trunc('hour', now()) + INTERVAL '3 days',
                          date_trunc('hour', now()) + INTERVAL '3 days 1 hour', '[)'), 'AVAILABLE')
    RETURNING id
  `, [tutor.id]);
  return rows[0].id;
}

async function screenshot(name) {
  const folder = process.env.SYSTEM_SCREENSHOTS;
  if (folder) {
    shot += 1;
    fs.mkdirSync(folder, { recursive: true });
    await page.screenshot({ path: path.join(folder, `${String(shot).padStart(2, '0')}-${name}.png`) });
  }
}

const onPage = (name) => page.waitForFunction((file) => window.location.pathname.endsWith(file), {}, name);
const textOf = (selector) => page.$eval(selector, (node) => node.textContent.trim());

async function fill(selector, value) {
  await page.click(selector, { count: 3 });
  await page.type(selector, value);
}

async function signIn(password) {
  await fill('#email', student.email);
  await fill('#password', password);
  await page.click('#login-form button[type="submit"]');
}

beforeAll(async () => {
  execFileSync('node', ['src/database/migrate.js'], { cwd: BACKEND, env: process.env, stdio: 'pipe' });
  execFileSync('node', ['src/database/seed.js'], { cwd: BACKEND, env: process.env, stdio: 'pipe' });
  slotId = await createTutorWithSlot();

  apiServer = await listen(app, API_PORT);
  webServer = await listen(express().use(express.static(FRONTEND)), WEB_PORT);

  const executablePath = BROWSERS.find((candidate) => fs.existsSync(candidate));
  if (!executablePath) {
    throw new Error('Chrome/Edge not found. Set the CHROME_PATH environment variable.');
  }
  browser = await puppeteer.launch({ executablePath, args: ['--no-sandbox'] });
  page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 860 });
});

afterAll(async () => {
  await browser?.close();
  await new Promise((resolve) => (webServer ? webServer.close(resolve) : resolve()));
  await new Promise((resolve) => (apiServer ? apiServer.close(resolve) : resolve()));
  await db.pool.end();
});

describe('Student journey in the browser (system tests)', () => {
  it('ST-01 registers a student account and is sent to the login page (CU-01)', async () => {
    await page.goto(`${WEB}/register.html`);
    await fill('#firstName', student.firstName);
    await fill('#lastName', student.lastName);
    await fill('#email', student.email);
    await fill('#password', student.password);
    await screenshot('register');
    await page.click('#register-form button[type="submit"]');

    await onPage('/login.html');
    expect(page.url()).toContain('registered=1');
    const { rows } = await db.query('SELECT role, password_hash FROM users WHERE email = $1', [student.email]);
    expect(rows[0].role).toBe('STUDENT');
    expect(rows[0].password_hash).toMatch(/^\$2[aby]\$12\$/); // bcrypt, cost 12 (NFR-02)
  });

  it('ST-02 rejects a wrong password with a generic message (CU-02 A1)', async () => {
    await signIn('WrongPassword1');
    await page.waitForSelector('#form-message:not([hidden])');
    expect(await textOf('#form-message')).toBe('Invalid email or password.');
    await screenshot('login-wrong-password');
  });

  it('ST-03 signs in and lands on an empty dashboard (CU-02, CU-11)', async () => {
    await signIn(student.password);
    await onPage('/dashboard.html');
    await page.waitForSelector('#list-upcoming .empty-state');
    expect(await textOf('#list-upcoming')).toBe('You have no upcoming sessions.');
    const cookies = await browser.cookies();
    const session = cookies.find((cookie) => cookie.name === 'token');
    expect(session.httpOnly).toBe(true); // ADR 4: JavaScript never sees the token
  });

  it('ST-04 finds the tutor by name and opens their calendar (CU-06, CU-07)', async () => {
    await page.goto(`${WEB}/tutors.html`);
    // The page first lists every tutor; search once that first list is on screen.
    await page.waitForSelector('.tutor-card');
    await fill('#search', tutor.lastName);
    await page.click('#search-form button[type="submit"]');
    await page.waitForFunction(
      (name) => {
        const titles = [...document.querySelectorAll('.tutor-card h2')];
        return titles.length > 0 && titles.every((h2) => h2.textContent.includes(name));
      },
      {},
      tutor.lastName
    );
    expect(await page.$$eval('.tutor-card', (cards) => cards.length)).toBe(1);

    const [toggle] = await page.$$('.tutor-card button[aria-controls^="availability-"]');
    await toggle.click();
    await page.waitForSelector('.availability-panel button.slot-chip');
    expect(await page.$$eval('.availability-panel button.slot-chip', (slots) => slots.length)).toBe(1);
    await screenshot('tutor-calendar');
  });

  it('ST-05 books the slot with a session type and an inquiry (CU-08)', async () => {
    await page.click('.availability-panel button.slot-chip');
    await page.waitForSelector('#booking-dialog[open]');
    await page.click('input[name="sessionType"][value="DEEP_DIVE"]');
    await page.type('#inquiry', INQUIRY);
    await screenshot('booking-dialog');
    await page.click('#confirm-booking');

    await onPage('/dashboard.html');
    const { rows } = await db.query(`
      SELECT a.status, a.session_type, a.student_inquiry, s.status AS slot_status
      FROM appointments a JOIN availability_slots s ON s.id = a.slot_id
      WHERE a.slot_id = $1
    `, [slotId]);
    expect(rows).toEqual([{ status: 'CONFIRMED', session_type: 'DEEP_DIVE', student_inquiry: INQUIRY, slot_status: 'BOOKED' }]);
  });

  it('ST-06 shows the booked session under Upcoming Sessions (CU-11)', async () => {
    await page.waitForSelector('#list-upcoming .appointment-card');
    const card = await textOf('#list-upcoming .appointment-card');
    expect(card).toContain(`${tutor.firstName} ${tutor.lastName}`);
    expect(card).toContain('Deep Dive');
    expect(card).toContain(INQUIRY);
    expect(card).toContain('Confirmed');
    await screenshot('dashboard-upcoming');
  });

  it('ST-07 cancels the session with a reason; the slot is free again (CU-09)', async () => {
    const [cancel] = await page.$$('#list-upcoming .appointment-card button.btn');
    await cancel.click();
    await page.waitForSelector('#cancel-dialog[open]');
    expect(await page.$eval('#cancel-late-warning', (node) => node.hidden)).toBe(true); // > 4 h ahead
    await page.type('#cancel-reason', REASON);
    await page.click('#confirm-cancel');

    await page.waitForSelector('#list-upcoming .empty-state');
    await page.click('#tab-history');
    await page.waitForSelector('#list-history .appointment-card');
    const card = await textOf('#list-history .appointment-card');
    expect(card).toContain('Cancelled');
    expect(card).toContain(REASON);
    await screenshot('dashboard-history');

    const { rows } = await db.query(`
      SELECT a.status, a.is_late_cancellation, s.status AS slot_status
      FROM appointments a JOIN availability_slots s ON s.id = a.slot_id
      WHERE a.slot_id = $1
    `, [slotId]);
    expect(rows).toEqual([{ status: 'CANCELLED', is_late_cancellation: false, slot_status: 'AVAILABLE' }]);
  });

  it('ST-08 signs out, and the dashboard then sends the visitor to the login page (CU-11 A1)', async () => {
    await page.click('#logout-button');
    await onPage('/login.html');
    await page.goto(`${WEB}/dashboard.html`);
    await onPage('/login.html');
    expect(page.url()).toBe(`${WEB}/login.html`);
  });
});
