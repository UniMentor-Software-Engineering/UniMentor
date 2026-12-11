---
eyebrow: PHASE 3 · SECTION 05
title: Quality, Testing and Validation
subtitle: UniMentor / Software Engineering · Testing strategy (unit, integration, system), detailed test case table and a static-analysis deep dive with PMD and ESLint.
footer: UNIMENTOR / PHASE 3
---

## 5.1 Testing Strategy

This section explains how UniMentor is verified. Each level of testing answers a different question, uses its own tools and replaces a different part of the system with a stand-in. Every number in this section comes from the run on **11 December 2026** of the code on branch `quality/phase3-static-analysis`. The same suites run in GitHub Actions on every Pull Request.

| Level | Question it answers | What is real | What is replaced | Tools | Location | Tests |
|---|---|---|---|---|---|---|
| **Unit** (logic) | Does one function apply the rule correctly? | One service, middleware, template or helper | Repositories, database, email provider (`jest.mock`) | Jest 30 | `tests/unit/`, `tests/db.test.js` | 161 |
| **Integration: API** | Do the layers work together over HTTP? | Express app, middleware chain, controllers, services | The data layer (repositories) | Jest + Supertest 7 | `tests/integration/*Routes.test.js`, `tests/health.test.js` | 87 |
| **Integration: database** | Do the SQL, constraints and transactions behave? | Services, repositories, PostgreSQL 17 | Nothing in the data path | Jest + real PostgreSQL | `tests/integration/` (8 files), `tests/db/` | 42 + 32 |
| **System** (user flow) | Can a user complete the use case in the product? | Browser, frontend pages, API, database | Nothing (emails go to the console provider) | puppeteer-core 25 + Chrome | `tests/system/` | 8 |

**Total: 330 automated tests, all passing.** The NFR-04 coverage threshold is enforced by Jest: the run fails below 70 % of lines. Line coverage is **92.85 %** (statements 92.56 %, branches 84.29 %, functions 92.96 %).

<figure><img src="img/5-1-test-results.png" alt="Results of the three test suites"><figcaption>Figure 5.1 — The three suites on 11 December 2026: 290 tests with coverage, 32 against an empty PostgreSQL, 8 in Chrome.</figcaption></figure>

### 5.1.1 Unit Tests (Logic)

Unit tests check business rules where they are implemented, without HTTP or a database. Each rule lives in exactly one service (dependency rule, Section 4.1.2), so a rule can be tested in isolation by replacing the repository with a Jest mock that returns prepared rows.

```js
// tests/unit/bookingService.test.js — CU-08 A1, with the repositories mocked
it('uses the CU-08 A1 message when the slot is already booked', async () => {
  availabilityRepository.findSlotById.mockResolvedValue({ id: SLOT_ID, status: 'BOOKED' });
  await expect(bookingService.createBooking(STUDENT_ID, SLOT_ID))
    .rejects.toMatchObject({ statusCode: 409, code: 'SLOT_UNAVAILABLE' });
  expect(appointmentRepository.createBooking).not.toHaveBeenCalled();
});
```

What the unit level covers: input validation and error codes of every service (CU-01 passwords and domains, CU-03 meeting links, CU-08 session types and inquiries, CU-12 ratings), the login lockout counter (CU-02 A3), each link of the security chain (`verifyJWT`, `requireRole`, `csrfProtection`, Section 4.3.1), the email templates and the HTML escaping (NFR-02), the notification adapters and the reminder cycle (Section 4.3.3), and the two modules added by the static-analysis fixes (`logger`, `businessRules`, Section 5.3). The 290 tests of the main suite run in about 2 seconds, so developers run them on every change.

**Limit.** A mock answers whatever it is told to answer. A wrong column name or a missing constraint passes every unit test. The next level catches those faults.

### 5.1.2 Integration Tests (API / Database)

Integration tests check that independently written parts work together. UniMentor has two kinds:

- **API integration (Supertest).** The real Express application receives HTTP requests in memory (`app.js` does not open a port, Section 4.1.4) and runs the whole chain: CORS, Helmet, CSRF header, JWT cookie, account status, role, controller and service. Only the repositories are mocked. These tests prove the HTTP contract that `frontend/js/api.js` relies on: status codes, the `{ error: { status, message, code } }` format, cookie flags (`HttpOnly`, `SameSite`) and the order of the security checks. For example, a POST without the CSRF header gets 403 before the session is even checked.
- **Database integration (real PostgreSQL).** Services and repositories run against PostgreSQL 17 with the migrations and seed applied. These tests verify what only the database can enforce: the `EXCLUDE` constraints against overlapping slots and sessions (BR-CONF-05), the 60-minute check (BR-CONF-03), the `SELECT … FOR UPDATE` booking transaction, the append-only trigger on `audit_logs` (CU-14), accent-insensitive search with `unaccent` (CU-06) and the 2-hour filter (BR-CONF-01). The concurrency test (NFR-03) fires two bookings of the same slot at the same time and requires exactly one `201` and one `409`.

The separate suite `npm run test:db` (32 tests) starts from an **empty** database. It applies the migrations twice (they must be idempotent) and tests the administration scripts (`db:create-admin`, `db:reset-password`), simultaneous registrations with the same email and the lockout under simultaneous wrong passwords.

### 5.1.3 System Tests (User Flow)

System tests treat UniMentor as a black box and use it the way a student does. `npm run test:system` starts the API on port 3000 and a static server for `frontend/` on port 5500. It then drives a real Chrome with puppeteer-core through one student's journey. Nothing is mocked. The test clicks the same buttons a person would, and after each step it also checks the database.

<div class="ids">

| ID | Step (use case) | What the test checks |
|---|---|---|
| ST-01 | Register (CU-01) | Form submitted, redirected to `login.html?registered=1`; stored role STUDENT and bcrypt cost 12 |
| ST-02 | Wrong password (CU-02 A1) | Message "Invalid email or password." shown on the form |
| ST-03 | Sign in (CU-02, CU-11) | Lands on the dashboard; the session cookie is `HttpOnly` |
| ST-04 | Search and calendar (CU-06, CU-07) | Exactly one tutor card for the name searched; one bookable slot |
| ST-05 | Book (CU-08) | Deep Dive + inquiry; appointment CONFIRMED and slot BOOKED in the database |
| ST-06 | Dashboard (CU-11) | The session appears under Upcoming with tutor, type, inquiry and status |
| ST-07 | Cancel with a reason (CU-09) | No late warning (> 4 h); history shows Cancelled + reason; slot AVAILABLE again |
| ST-08 | Sign out (CU-11 A1) | The dashboard now sends the visitor back to the login page |

</div>

The test creates its own tutor with one slot three days ahead. This way it does not depend on the seed slots or on the time of day it runs. `SYSTEM_SCREENSHOTS=<folder>` saves one screenshot per step; Figures 5.2 and 5.3 come from that run.

<figure class="pair"><div class="images"><img src="img/5-1-system-04-booking-dialog.png" alt="Booking dialog during ST-05"><img src="img/5-1-system-06-dashboard-history.png" alt="Dashboard history after ST-07"></div><figcaption>Figure 5.2 (left) — ST-05: the system test chooses "Deep Dive", writes the inquiry and confirms the booking. Figure 5.3 (right) — ST-07: after the cancellation the session is in History as "Cancelled by you" with its reason.</figcaption></figure>

Only this level can find faults *between* the frontend and the API: a renamed field in the JSON, a cookie the browser refuses to store, a redirect to the wrong page, or a button that is never enabled. Writing it surfaced two findings:

- **A timing assumption.** The tutor page first loads every tutor and then the search results. The first version of ST-04 counted the cards too early and saw three. The test now waits until every card matches the search. In normal use the page behaves correctly.
- **A cosmetic defect** (Figure 5.3, bottom right corner): two notifications shown within a few seconds overlap instead of stacking. Recorded for the frontend backlog; it does not affect any use case.

### 5.1.4 Non-Functional Validation

| NFR | Verification | Result |
|---|---|---|
| NFR-01 Performance | Artillery, `tests/load/directory.yml`: 50 virtual users, 9,000 directory requests against the deployed API | p95 = 194 ms, no errors (limit 200 ms), Section 4.1.5 |
| NFR-02 Security | OWASP ZAP baseline scan of the live site; `npm audit` in CI; integration tests for cookie flags, CSRF and headers | 0 failures, 58 rules passed; one real warning fixed (forms without `method`) |
| NFR-03 Concurrency | `bookingConcurrency.test.js`, simultaneous requests for one slot | Exactly one booking stored, the other gets 409 |
| NFR-04 Maintainability | Jest coverage threshold (70 %) and ESLint in CI; static analysis in Section 5.3 | 92.85 % lines; ESLint 0 problems |

**Deviation from Phase 1.** Section 4 of the Phase 1 requirements planned SonarQube and k6. Artillery alone covered the load test. SonarQube was replaced by PMD and ESLint, the tools this phase requires (Section 5.3); both run locally and in CI without an external server.

### 5.1.5 Execution and Continuous Integration

| Command | Suite | Needs |
|---|---|---|
| `npm test` / `npm run test:coverage` | Unit + integration (290) | A migrated and seeded PostgreSQL for the 8 database files |
| `npm run test:db` | Real-database suite (32) | `TEST_DATABASE_URL`, an empty database that may be erased |
| `npm run test:system` | System tests in Chrome (8) | `TEST_DATABASE_URL`, Chrome, ports 3000 and 5500 |
| `npm run lint` | ESLint with the quality rules | — |

GitHub Actions runs three jobs on every Pull Request, each with its own PostgreSQL 17 container. The first runs lint, the tests with coverage and `npm audit`. The second runs the real-database suite. The third, added in this phase, runs the system tests with the Chrome that GitHub's Ubuntu runners include. A Pull Request is merged only when all three are green.

## 5.2 Test Case Table

The table lists the main test cases by use case, with the business rules and the NFRs they cover. **Level**: U = unit, I = integration (API or database), DB = real-database suite, S = system test. Every case is automated; the file in the description is the one that runs it. The **Actual Result** column is the outcome of the run on 11 December 2026.

<div class="compact ids">

| ID | Description | Pre-condition | Input Data | Expected Result | Actual Result |
|---|---|---|---|---|---|
| TC-01 | CU-01 register a student (S, ST-01) | No session; email not registered | Sofia Systemtest, `sofia.…@myuax.com`, `SystemTest2026`, STUDENT | 201; redirect to `login.html?registered=1`; bcrypt hash cost 12 | As expected: redirected; hash `$2b$12$…`, role STUDENT. **Pass** |
| TC-02 | CU-01 A1 duplicate email (U `authService`, DB) | Email already registered | Same email, sent twice at the same time | 409 `EMAIL_IN_USE`; exactly one account | One 201 and one 409; one row in `users`. **Pass** |
| TC-03 | CU-01 A2 weak password (U `authService`) | No session | Password `abc` | 400 `WEAK_PASSWORD`, listing every missing requirement | 400 "Password must contain at least 8 characters and a digit." **Pass** |
| TC-04 | CU-01 precondition: university domain (U) | No session | `ana@gmail.com` | 400 `INVALID_EMAIL` | 400 "Use your university email address." **Pass** |
| TC-05 | CU-01 self-registration as admin (U) | No session | role = `ADMIN` | 400 `INVALID_ROLE` | 400 "Role must be STUDENT or TUTOR." **Pass** |
| TC-06 | CU-02 sign in (S, ST-03; I `authRoutes`) | Active account | Correct email and password | 200; `HttpOnly` cookie with a JWT holding only `sub` and `role`; dashboard | Cookie `token` HttpOnly; dashboard shown. **Pass** |
| TC-07 | CU-02 A1 wrong password (S, ST-02) | Active account | Wrong password `WrongPassword1` | 401 "Invalid email or password." | Message shown on the form; counter +1. **Pass** |
| TC-08 | CU-02 A2 suspended account (U `authService`) | Account SUSPENDED | Correct password | 403 `ACCOUNT_SUSPENDED` | 403. **Pass** |
| TC-09 | CU-02 A3 lockout (U; DB, simultaneous) | Active account | 5 wrong passwords, then the right one | 429 `ACCOUNT_LOCKED` for 15 min; `ACCOUNT_LOCKED` audit entry | Locked after the 5th, also when sent at once; 429; audited. **Pass** |
| TC-10 | CU-03 update profile (DB) | Signed in as tutor | Bio, `https://meet.google.com/…`, 2 subjects | 200; profile updated, subjects replaced | Profile and `tutor_subjects` replaced in one transaction. **Pass** |
| TC-11 | CU-03 A1 no subjects (U `tutorService`) | Signed in as tutor | `subjectIds: []` | 400 `SUBJECTS_REQUIRED`; nothing stored | 400; repository not called. **Pass** |
| TC-12 | CU-03 A2 invalid meeting link (U) | Signed in as tutor | `http://meet.google.com/abc`, `https://malicious-site.com` | Rejected; 400 `INVALID_MEETING_URL` | Both rejected. **Pass** |
| TC-13 | CU-04 publish availability (I `availabilityPublication`) | Tutor with profile and subject | 3-hour interval tomorrow | 3 AVAILABLE 60-minute slots | 3 slots published. **Pass** |
| TC-14 | CU-04 A1 overlapping interval (I) | One slot already published | Interval covering it and the next hour | Free hour published; overlap skipped `OVERLAPPING_SLOT` | 1 published, 1 skipped. **Pass** |
| TC-15 | CU-04 slot in the past (I) | Tutor ready | Interval that started 1 h ago | Skipped `PAST_SLOT` | Skipped. **Pass** |
| TC-16 | CU-05 block a free slot (I `availabilityBlocking`) | Tutor's own AVAILABLE slot | `PATCH /api/appointments/availability/:id/block` | 200; slot UNAVAILABLE | UNAVAILABLE. **Pass** |
| TC-17 | CU-05 A1 slot already booked (I) | Slot BOOKED | Block request | 409; slot unchanged | 409. **Pass** |
| TC-18 | CU-06 accent-insensitive search (DB) | Seed tutors | `search=garcia` | Tutor "García" returned | Returned. **Pass** |
| TC-19 | CU-06 subject filter (DB) | Seed tutors | `subjectId=SOFT301` | Only tutors of that subject, with all their subjects, no meeting link | As expected. **Pass** |
| TC-20 | CU-06 malicious query (DB; U `tutorRepository`) | — | `search=%00`, `search=a&search=b`, `search=100%_a` | 400 (not 500); `%` and `_` matched literally | 400; wildcards escaped. **Pass** |
| TC-21 | CU-07 calendar + BR-CONF-01 (I `availabilityCalendar`) | Slots at +1 h and +48 h, one booked, one blocked | `GET /api/tutors/:id/availability` | Only the free slot > 2 h ahead | Only that slot, in time order. **Pass** |
| TC-22 | CU-08 book a session (S, ST-05) | Signed-in student; free slot +3 days | DEEP_DIVE + inquiry | 201; appointment CONFIRMED; slot BOOKED; dashboard | As expected in browser and database. **Pass** |
| TC-23 | CU-08 A1 + NFR-03 race (I `bookingConcurrency`) | One free slot | Two bookings of the slot at the same time | Exactly one 201, the other 409 `SLOT_UNAVAILABLE` | 1 success, 1 rejected with 409; 1 row. **Pass** |
| TC-24 | CU-08 A2 + BR-CONF-04 quota (I `bookingRules`) | Student with 3 active bookings | A 4th booking | 400 `BOOKING_LIMIT_REACHED` | 400 "maximum limit of 3 active appointments". **Pass** |
| TC-25 | CU-08 A3 + BR-CONF-01 notice (I `bookingAdvanceNotice`) | Slot starting in 1 h | Booking request | 409 `BOOKING_TOO_LATE` | 409 "at least 2 hours advance notice". **Pass** |
| TC-26 | BR-CONF-05 student overlap (I `bookingRules`) | Student booked at 10:00 with tutor A | Booking at 10:00 with tutor B | 409 `STUDENT_OVERLAP` (exclusion constraint) | 409. **Pass** |
| TC-27 | CU-09 cancel in time (S, ST-07) | Confirmed session > 4 h ahead | Reason "I found the answer…" | CANCELLED, not late; slot AVAILABLE; reason in history | As expected. **Pass** |
| TC-28 | CU-09 A1 late cancellation (I `appointmentCancellation`) | Confirmed session < 4 h ahead | Cancel request | Late flag set; slot stays UNAVAILABLE; late count +1 | As expected. **Pass** |
| TC-29 | CU-09 not a participant (I `appointmentRoutes`) | Another student's session | Cancel request | 403; session unchanged | 403. **Pass** |
| TC-30 | CU-10 reminder cycle (I `p5History`) | Sessions at +5 h, +30 h, and +7 h already reminded | One scheduler cycle | Only the +5 h session; `reminder_sent` set after both emails | Only that one; flagged once. **Pass** |
| TC-31 | CU-10 A1 provider failure (U, I) | Pending reminder; provider throws | One cycle | Error logged; stays queued for next cycle | Logged "will retry next cycle"; not flagged. **Pass** |
| TC-32 | CU-11 dashboard lists (S, ST-06; I `p5History`) | One upcoming and one ended session | `GET /appointments/me` | Upcoming vs history; ended → COMPLETED | As expected. **Pass** |
| TC-33 | CU-11 A1 no / expired session (S, ST-08; U) | Signed out or expired JWT | Open `dashboard.html` | 401; cookie cleared; redirect to login | Redirected to `login.html`. **Pass** |
| TC-34 | CU-12 rating rules (U; I `p5History`) | Session ended; student rated before | Ratings 0, 6, 3.5, "5"; a second rating | 400 `INVALID_RATING`; 409 `ALREADY_RATED` | As expected. **Pass** |
| TC-35 | CU-12 A1 feedback too early (I) | Session not ended | Notes or rating | 409 `SESSION_NOT_COMPLETED` | 409 "accessible only after session completion". **Pass** |
| TC-36 | CU-13 suspend a tutor (DB) | Signed in as admin | Tutor ID + reason | SUSPENDED; future sessions cancelled; slots UNAVAILABLE; session revoked; audited | As expected; old cookie → 403. **Pass** |
| TC-37 | CU-13 A1 non-admin (I `adminRoutes`) | Signed in as student / tutor | `POST /admin/users/:id/suspend` | 403 | 403 for both roles. **Pass** |
| TC-38 | CU-14 audit log append-only (DB) | Audit rows exist | SQL `UPDATE` / `DELETE` | Rejected by trigger | "audit_logs is append-only". **Pass** |
| TC-39 | NFR-02 CSRF (U, I) | Valid session | POST without `X-Requested-With` | 403 `CSRF`, before the session check | 403. **Pass** |

</div>

## 5.3 Static Analysis (Deep Dive)

### 5.3.1 Tools and How They Were Applied

PMD and Checkstyle were written for Java. UniMentor is JavaScript (ADR 1), so the tools were applied as follows:

- **PMD 7.30.0** ships JavaScript rules (categories *bestpractices*, *codestyle*, *errorprone*, *performance*) and the copy-paste detector **CPD**. It ran on `backend/src` with every JavaScript rule. The tuned rule set is versioned in `backend/pmd/ruleset.xml`.
- **Checkstyle** has no JavaScript support. Its design checks (`CyclomaticComplexity`, `MethodLength`, `ExecutableStatementCount`, `ParameterNumber`, `NestedIfDepth`, `NeedBraces`, `MagicNumber`) have direct ESLint equivalents (`complexity`, `max-lines-per-function`, `max-statements`, `max-params`, `max-depth`, `curly`, `no-magic-numbers`). They are now part of `backend/eslint.config.js`, so `npm run lint` and CI apply them permanently.

**PMD's limits on modern JavaScript.** PMD parses JavaScript with Mozilla Rhino, which does not support `async`/`await`, `??` or optional chaining. It reported parse errors for **34 of the 50** backend files and skipped its rules there (Figure 5.4). Three files also made a rule crash (`NullPointerException`). Of the 105 violations of the default rule set, 85 were false positives:

| PMD rule | Hits | Verdict |
|---|---|---|
| `GlobalVariable` | 69 | False positive: it flags `module.exports`, `this.x =` and SQL text inside template literals. Excluded in `ruleset.xml`. |
| `AvoidTrailingComma` | 16 | Obsolete: protects Internet Explorer 8; valid since ES5. Excluded. |
| `AvoidConsoleStatements` | 12 | **Real** (warning 4) |
| `IfStmtsMustUseBraces` | 8 | **Real** (warning 5) |

<figure><img src="img/5-3-pmd-parse-errors.png" alt="PMD parse errors on async/await"><figcaption>Figure 5.4 — PMD's Rhino parser rejects <code>await</code> ("identifier is a reserved word") and skips the rules for that file.</figcaption></figure>

Because of this, ESLint was used as the main analyser, and PMD's two real findings were confirmed by ESLint as well. **CPD** (minimum 50 tokens) found no duplication in the backend, and three small blocks of 5 to 8 lines in the frontend. Before the fixes, ESLint with the quality rules reported **56 problems** (28 errors, 28 warnings). After them it reports **0**.

<figure><img src="img/5-3-pmd-before.png" alt="PMD report before the fixes"><figcaption>Figure 5.5 — PMD with <code>pmd/ruleset.xml</code> on <code>main</code> before the fixes: 12 console statements and 8 if statements without braces.</figcaption></figure>

The five warnings below were chosen by risk: those that make defects likelier or harder to find, ahead of the purely stylistic ones.

### 5.3.2 Warning 1: Cyclomatic Complexity Too High

**Technical violation.** ESLint `complexity` (Checkstyle `CyclomaticComplexity`, maximum 10). `bookingService.createBooking` had a complexity of **17**: 16 independent paths through one function that validated the IDs, trimmed and checked the inquiry, defaulted and checked the session type, looked up the slot and then booked. `tutorService.updateProfile` (13), `templates.cancellationNotice` (13), `bookingService.submitReview` (12) and `authService.register` (11) exceeded the limit as well. ESLint `no-param-reassign` also flagged `createBooking`, because it overwrote its own parameters `studentInquiry` and `sessionType`.

<figure><img src="img/5-3-w1-complexity-before.png" alt="ESLint complexity warnings before"><figcaption>Figure 5.6 — The five functions above the complexity limit before the fix.</figcaption></figure>

**Risk.** Seventeen paths need at least seventeen test cases to cover every branch; the coverage report showed several of them never ran. Every new rule added to the function multiplies the paths. Reassigning parameters hides the original input when an error has to be investigated. The same trim/max-length/empty-to-NULL logic was also copied into three functions (inquiry, cancellation reason, feedback), so a fix in one copy would miss the others.

**Resolution.** `createBooking` now reads as the steps of CU-08. Each validation is a small named function with one responsibility, and one `optionalText()` helper replaces the three copies:

```js
async function createBooking(studentId, slotId, studentInquiry = null, sessionType = DEFAULT_SESSION_TYPE) {
  if (!isUuid(studentId) || !isUuid(slotId)) {
    throw new AppError(400, 'Invalid student or slot ID', 'INVALID_ID');
  }
  const inquiry = optionalText(studentInquiry, {
    max: MAX_INQUIRY_LENGTH, code: 'INVALID_INQUIRY', notText: 'Invalid student inquiry',
  });
  const type = normalizeSessionType(sessionType);
  await requireAvailableSlot(slotId);
  const appointment = await appointmentRepository.createBooking(slotId, studentId, inquiry, type);
  ...
}
```

The same treatment was applied to the other four: `register` delegates to `requireUniversityEmail`, `requireStrongPassword`, `requireSelfRegisterRole` and `createUser`; `updateProfile` to `requireSubjectIds`, `requireValidBio` and `requireValidMeetingUrl`; and the email templates share `participants()` and `cancellationIntro()`. No function is above the limit any more (the highest, `runReminderCycle`, is exactly 10), and the existing unit tests passed unchanged, which shows the behaviour did not change.

### 5.3.3 Warning 2: Method Too Long and a 614-Line Repository

**Technical violation.** ESLint `max-lines-per-function` (Checkstyle `MethodLength`, maximum 50) and `max-lines` (maximum 400). `appointmentRepository.createBooking` was **78** lines long and `cancelAppointment` **62**; `tutorRepository.findTutors` had 58 lines and 22 statements. `appointmentRepository.js` had **614** lines and two responsibilities: availability slots (CU-04, CU-05, CU-07) and appointments (CU-08 to CU-12).

<figure><img src="img/5-3-w2-length-before.png" alt="ESLint length warnings before"><figcaption>Figure 5.7 — Long functions and the oversized repository file before the fix.</figcaption></figure>

**Risk.** `createBooking` is the most critical transaction of the system (NFR-03): it locks the student and the slot, checks three business rules, inserts and updates. With everything in one 78-line callback, a reviewer cannot see the order of the locks at a glance, and a misplaced change could silently break the protection against double bookings. A file with two responsibilities also grows faster and causes merge conflicts between the members who own CU-04 and CU-08.

**Resolution.** Each transaction is now a sequence of named steps. Each step is one query and keeps the original SQL:

```js
async function createBooking(slotId, studentId, studentInquiry = null, sessionType = 'STANDARD') {
  return await db.withTransaction(async (client) => {
    await lockStudent(client, studentId);                 // BR-CONF-04 serialization
    const slot = await lockBookableSlot(client, slotId);  // FOR UPDATE, A1, A3 / BR-CONF-01
    await requireBookingQuota(client, studentId);         // A2 / BR-CONF-04
    const appointment = await insertAppointment(client, slot, { studentId, studentInquiry, sessionType });
    await setSlotStatus(client, slot.id, 'BOOKED');
    return appointment;
  });
}
```

`cancelAppointment` was split into `lockCancellableAppointment`, `markCancelled` and `recordLateCancellation`. Its time checks now use the database clock, as the booking checks already did, so the API server and PostgreSQL can no longer disagree about what "4 hours before" means. The slot functions moved to a new `availabilityRepository.js` (213 lines); `appointmentRepository.js` dropped to 385 lines. The real-PostgreSQL integration tests (booking rules, advance notice, cancellation, concurrency) passed before and after, which confirms the transactions behave exactly as before.

### 5.3.4 Warning 3: Magic Numbers Duplicating Business Rules

**Technical violation.** ESLint `no-magic-numbers` (Checkstyle `MagicNumber`). With HTTP status codes excluded as noise, it flagged literals such as `4` in the late-cancellation check, `8` as the minimum password length and `1000 * 60 * 60`. A manual search added what the linter cannot see: the literals inside SQL strings. The 2-hour rule of BR-CONF-01 was written as `INTERVAL '2 hours'` in **three queries in two files**.

<figure><img src="img/5-3-w3-magic-before.png" alt="Business rules written as literals"><figcaption>Figure 5.8 — BR-CONF-01, BR-CONF-02 and the CU-01 password length written as literals, three of them inside SQL.</figcaption></figure>

**Risk.** A business rule must have one source of truth. If the university changes the notice period to 3 hours and only two of the three queries are updated, the calendar (CU-07) shows a slot that the booking (CU-08) then rejects. No single test would fail, because each query is still consistent with its own test. Error messages that repeat the number ("limit of 3 active appointments") would drift too.

**Resolution.** A new module `src/config/businessRules.js` holds BR-CONF-01 to BR-CONF-05 and the limits of CU-01, CU-02, CU-10 and CU-12 in one frozen object. Services, repositories, messages and email templates read their values from it. The SQL intervals are built once from the same numbers:

```js
BOOKING_NOTICE_HOURS: 2,       // BR-CONF-01
LATE_CANCELLATION_HOURS: 4,    // BR-CONF-02
MAX_ACTIVE_APPOINTMENTS: 3,    // BR-CONF-04
...
BOOKING_NOTICE_SQL: sqlHours(rules.BOOKING_NOTICE_HOURS),   // "INTERVAL '2 hours'"
```

`sqlHours()` only accepts whole, non-negative numbers and is never given user input; a unit test checks that `sqlHours('2; DROP TABLE users')` is rejected. The queries keep their bind parameters, so NFR-02 (parameterized SQL) still holds. After the fix, the search for hard-coded intervals and thresholds finds nothing (Figure 5.11).

### 5.3.5 Warning 4: Console Statements Instead of a Logger

**Technical violation.** PMD `AvoidConsoleStatements` (12 hits) and ESLint `no-console`: `console.log/error/warn` called directly from the error handler, the health check, the database pool, the notification module and the server.

<figure><img src="img/5-3-w4-console-before.png" alt="PMD AvoidConsoleStatements before"><figcaption>Figure 5.9 — PMD <code>AvoidConsoleStatements</code> before the fix (the <code>performance</code> category).</figcaption></figure>

**Risk.** PMD's message names performance. On a server, the bigger risks are operational and security-related. The production log on Render had no timestamps or levels, so an incident could not be placed in time or filtered by severity. Nothing could quiet debug output without editing code. And `errorHandler.js` wrote the whole error object, including stack traces with file paths and, for database errors, SQL text, into the production log (NFR-02).

**Resolution.** `src/utils/logger.js` is now the only module that writes to the console. Every line carries an ISO timestamp and a level (`2026-12-11T09:30:00.000Z ERROR …`). `LOG_LEVEL` filters lines without a code change, and in production an error is written as its name and message, without the stack. The other modules call `logger.info/warn/error`, and the reminder scheduler and `NotificationService` receive it as their default injected logger, so tests still pass a silent one. `no-console` is now an ESLint **error**. The only remaining PMD hits are the five in the command-line scripts (`npm run db:*`), where the console *is* the user interface; ESLint exempts that folder explicitly (Figure 5.10).

### 5.3.6 Warning 5: If Statements Without Braces

**Technical violation.** PMD `IfStmtsMustUseBraces` (8 hits) and ESLint `curly` (20 hits, Checkstyle `NeedBraces`): one-line `if` bodies without braces, for example in `authService.passwordProblems` and the null-byte check of `inputMiddleware.js`.

<figure><img src="img/5-3-w5-braces-before.png" alt="PMD IfStmtsMustUseBraces before"><figcaption>Figure 5.10 — PMD <code>IfStmtsMustUseBraces</code> before the fix. The three <code>NullPointerException</code> lines are PMD crashing on files it cannot parse (Section 5.3.1).</figcaption></figure>

**Risk.** Without braces, a second statement added under the `if` looks conditional but always runs. This is the mistake behind Apple's "goto fail" TLS vulnerability (2014). In UniMentor these `if` statements guard input validation (`inputMiddleware.js` rejects null bytes before they reach PostgreSQL) and password rules, where such a slip would quietly turn a check off.

**Resolution.** All 20 bodies were given braces (with `eslint --fix`, then laid out one statement per line), and `curly: ['error', 'all']` is now an **error** in `eslint.config.js`. A new unbraced `if` therefore fails `npm run lint` and the CI job.

### 5.3.7 Result After the Fixes

<figure><img src="img/5-3-eslint-after.png" alt="Checks after the fixes"><figcaption>Figure 5.11 — After the fixes: no complexity, length or brace warnings, no business rule written as a literal (grep exits with 1: no match), and <code>npm run lint</code> clean with every quality rule on.</figcaption></figure>

<figure><img src="img/5-3-pmd-after.png" alt="PMD after the fixes"><figcaption>Figure 5.12 — PMD after the fixes: only the console output of the command-line scripts remains, by design.</figcaption></figure>

| Check | Before | After |
|---|---|---|
| ESLint with the quality rules (`npm run lint`) | 56 problems (28 errors, 28 warnings) | **0** |
| PMD, `pmd/ruleset.xml` | 20 violations | 5 (command-line scripts, accepted) |
| Highest cyclomatic complexity | 17 | 10 (the limit) |
| Longest repository function / file | 78 / 614 lines | 46 / 385 lines |
| Places that define the 2-hour rule | 3 SQL queries | 1 constant |
| Tests passing / line coverage | 313, no system tests / 92.48 % | 330 / 92.85 % |

**Reviewed and accepted.** The eight `no-await-in-loop` warnings were reviewed one by one: every one of those loops is sequential on purpose. The four `await` statements that remain inside loops are marked with `eslint-disable-next-line` and a written reason. Migrations must run in file order. Reminders are sent one at a time to respect the email provider's limit (Brevo: 300 a day). Slots are published one at a time, so that each overlap is reported for its own slot (CU-04 A1).

**Known remaining debt.** The frontend JavaScript is not linted in CI: the ESLint configuration only covers `backend/`. A manual run with the same rules shows `dashboard.js › appointmentCard` with complexity 18 and `api.js › request` with complexity 15. The next step is to extend `eslint.config.js` to `frontend/` and apply the same refactoring.
