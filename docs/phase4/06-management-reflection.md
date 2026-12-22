---
eyebrow: PHASE 4 · SECTION 06
title: Management and Reflection
subtitle: UniMentor / Software Engineering · Consolidated ADR book, risk analysis with a probability vs. impact matrix, post-mortem and individual contributions.
footer: UNIMENTOR / PHASE 4
---

This section looks back at the whole project, from the first commit (18 September 2026) to the Phase 3 delivery (11 December 2026). Dates and figures come from the repository: its Git history, its 36 Pull Requests and its GitHub Actions runs. Probability and impact levels are the team's own assessment.

## 6.1 ADR Book (Consolidated)

### 6.1.1 Architecture Decisions of Phase 1

The seven decisions of Section 3 of the Phase 1 document, with their final status. Four were changed during the project; Section 4.4 gives the details.

<div class="ids compact">

| ADR | Decision | Alternatives rejected | Main reason | Final status |
|---|---|---|---|---|
| ADR 1 | **Node.js + Express** for the backend | Python (Django, FastAPI), Java (Spring Boot) | One language in the whole stack; good fit for I/O-bound work | **Kept** (Express 5) |
| ADR 2 | **PostgreSQL** as the database | MongoDB | ACID transactions and `SELECT … FOR UPDATE` against double bookings | **Kept** |
| ADR 3 | **HTML, CSS and JavaScript** without a framework | React / Next.js | No build step and less to learn, given the deadline | **Kept** |
| ADR 4 | **JWT in an `HttpOnly` cookie**, with CORS and CSRF protection | JWT in `localStorage` with the `Authorization` header | JavaScript cannot read the token, so XSS cannot steal it | **Amended** 21 Nov: Vercel proxies `/api`, so the cookie is first-party |
| ADR 5 | **FullCalendar** for the calendar | Toast UI Calendar, custom calendar | Lower risk than building a calendar | **Replaced** by our own weekly grid: one fixed view was enough |
| ADR 6 | **SendGrid** behind one Notification Service interface | Nodemailer with SMTP | Transactional email API; the provider can be replaced | **Amended** 21 Nov: Brevo in production, SendGrid kept as an option |
| ADR 7 | **Vercel + Render** for hosting | AWS EC2, DigitalOcean | No cost and automatic deployment from GitHub | **Amended** 21 Nov: the database moved from Render to Supabase |

</div>

### 6.1.2 Decisions Taken During Implementation and Testing

These decisions were explained in the documents of Phases 2 and 3 or in Pull Requests, but never had a number. They are numbered here for the first time, so that the book is complete.

<div class="ids compact">

| ADR | Decision | Alternative rejected | Main reason | Accepted cost | Source |
|---|---|---|---|---|---|
| ADR 8 | **Layered backend**: routes, controllers, services, repositories. Only repositories contain SQL | SQL inside the controllers | Rules can be tested without HTTP or a database (NFR-04) | More files per use case | 4.1.2, 4.3.2 |
| ADR 9 | **The database itself forbids overlaps**: `EXCLUDE` constraints and a unique index on active bookings, besides the row locks | Checks in application code only | A bug in the code cannot create a double booking (BR-CONF-05) | Depends on PostgreSQL features (`btree_gist`) | 4.2.3 |
| ADR 10 | **Chain of middlewares** for security, reading the account status from the database on each request | Trusting the JWT until it expires | A suspended account loses access at once (CU-13) | One extra query per authenticated request | 4.3.1 |
| ADR 11 | **Login lockout per account**, stored in `users` | IP rate limiter in memory | Many students share the campus network; the count must survive restarts | The logic lives in `authService`, not in a reusable link | 4.3.1 |
| ADR 12 | **Numbered SQL migrations**; one already in `main` is never edited | A single `schema.sql` run by hand | Every database reaches the same schema, and Render applies it on start | Every correction needs a new file | 4.2.5 |
| ADR 13 | **Reminder scheduler inside the API**, with a `reminder_sent` flag | A separate worker process | No extra service to host; a failed reminder is retried | The API must stay awake (ADR 14) | 4.3.3 |
| ADR 14 | **Supabase wakes the API** every 10 minutes (`pg_cron`, `pg_net`) | A scheduled GitHub workflow alone (now the backup) | GitHub did not start the scheduled runs reliably | Set up by hand, outside the migrations | 4.3.3, PR #35 |
| ADR 15 | **Email is sent after the `COMMIT`**, in the background | Sending inside the transaction | A slow provider cannot block or undo a booking | A lost email is only visible in the log | 4.3.3 |
| ADR 16 | **Real PostgreSQL in CI**, and system tests in a real Chrome | Mocked database only | Locks and constraints cannot be tested with mocks | Slower and more complex pipeline | 5.1 |
| ADR 17 | **ESLint and PMD** for static analysis | SonarQube, Checkstyle | Checkstyle does not support JavaScript; SonarQube needs a server | PMD cannot parse `async`/`await`, so ESLint is the main tool | 5.3.1 |
| ADR 18 | **Business rules in one module**, `businessRules.js` | Literals in services and SQL | One source of truth for BR-CONF-01 to 05 | One more import in each module | 5.3.4 |

</div>

**What the book shows.** The decisions about data and structure (ADR 1, 2, 3 and 8) did not change. The three amendments (ADR 4, 6 and 7) concern browsers and external services, whose behaviour or terms we did not control. Those ADRs had named the risk and a fallback in advance, so the changes left the business logic untouched. Only ADR 5 was a real change of mind.

## 6.2 Risk Analysis

### 6.2.1 Probability vs. Impact Matrix

Each risk is placed by its level **before mitigation**. Red cells required action, yellow cells a plan, and green cells only monitoring.

<table class="matrix">
<thead><tr><th>Probability</th><th>Low impact</th><th>Medium impact</th><th>High impact</th></tr></thead>
<tbody>
<tr><td><strong>High</strong></td><td class="medium"><strong>R9</strong> PMD cannot analyse modern JavaScript</td><td class="high"><strong>R5</strong> Render's free instance sleeps</td><td class="high"><strong>R1</strong> Double booking<br><strong>R2</strong> Browser drops the session cookie<br><strong>R3</strong> Late integration of the modules<br><strong>R4</strong> Free database expires</td></tr>
<tr><td><strong>Medium</strong></td><td class="low"><strong>R10</strong> Custom calendar takes too long</td><td class="medium"><strong>R6</strong> Email provider changes its terms</td><td class="high"><strong>R7</strong> Knowledge concentrated in one member</td></tr>
<tr><td><strong>Low</strong></td><td class="low">None</td><td class="low">None</td><td class="medium"><strong>R8</strong> Test seed run against production</td></tr>
</tbody>
</table>

### 6.2.2 High Probability / High Impact: How We Mitigated Them

**R1. Double booking.** *Two students reserve the same hour at the same time.* This was the main risk of the proposal: popular hours attract simultaneous requests, and one failure destroys trust in the product. We mitigated it in three layers:

1. `createBooking` locks the student and the slot with `SELECT … FOR UPDATE` inside one transaction, so the second request waits and then sees the slot as taken.
2. The database rejects overlaps on its own, through `EXCLUDE` constraints and a unique index on active bookings.
3. `bookingConcurrency.test.js` sends simultaneous requests to a real PostgreSQL in CI and requires exactly one booking and one 409 response.

*Result:* the test passes on every Pull Request. *Residual risk:* low. The automated test uses two simultaneous requests, not the 50 that goal G2 describes, so that larger test is still pending.

**R2. The browser drops the session cookie.** *The frontend and the API are on different sites, and some browsers block third-party cookies.* ADR 4 had identified the risk, and it happened on the first deployment. The mitigation was the fallback written in the ADR: Vercel forwards `/api/*` to Render, and the cookie becomes first-party. *Result:* the full flow was checked in production with Chrome and Brave. *Residual risk:* low; no check in Safari is recorded. Section 6.3.1 tells the full story.

**R3. Late integration of the modules.** *Authentication, bookings and notifications all depend on the schema, and on each other.* This risk also happened (Section 6.3.2). We reduced its effect with a working example module from the first week (the health check, copied by every use case), written reviews with a checklist for P2 and P3, and CI on every Pull Request. *Result:* all 14 use cases were in `main` on 19 November, one day before the Phase 2 deadline. *Residual risk:* none for this delivery, but the margin was too small.

**R4. The free database expires.** *Render deletes free PostgreSQL databases after 30 days, around 20 December in our case, before the end of the course.* On 21 November we moved to Supabase, whose free plan does not expire, in the same region as the API. The migrations rebuilt the schema, the data was copied and its checksums compared. Only the configuration changed. *Result:* the database is still online after the date on which the old one would have expired. *Residual risk:* low; Supabase pauses a project after a week without activity, which the scheduler prevents.

### 6.2.3 Remaining Risks

<div class="ids compact">

| ID | Risk | Response | Status |
|---|---|---|---|
| R5 | Render's free instance sleeps after 15 minutes without traffic, and no reminders are sent (CU-10) | Supabase calls `/api/health` every 10 minutes. The GitHub workflow is only a backup: it ran 87 times in its first month, out of more than 4,000 scheduled runs | Mitigated |
| R6 | The email provider changes its terms | It happened: SendGrid ended its permanent free plan. The interface of ADR 6 let us add `BrevoProvider` without touching any use case | Mitigated |
| R7 | One member knows most of the code, and an absence would stop the project | Documentation per module, step-by-step README, 330 automated tests | **Open**: 75 % of the commits come from one account |
| R8 | Running the test seed erases real data and creates accounts with a public password | `db:seed` refuses to run in production or on a remote database; `db:create-admin` creates the real administrator | Mitigated |
| R9 | PMD skips files that use `async`/`await` | ESLint with equivalent design rules is the main analyser | Accepted |
| R10 | Building our own calendar takes too long | Scope limited to one weekly view, with no drag and drop | Closed |

</div>

## 6.3 Post-Mortem Analysis

### 6.3.1 Technical Bottleneck: the Login That Worked and Did Not Work

**Symptom.** On the night of the first deployment (20 to 21 November), the administrator entered the correct password in production, the API answered `200 OK`, and the browser went straight back to the login page. No error was shown.

**Why it was the hardest bug.** Every part was correct when looked at alone:

- **All the tests passed.** In development, the page and the API both run on `localhost`, which the browser treats as the same site. The conditions for the bug did not exist there.
- **The server was right.** It verified the password and sent the cookie with the correct flags (`HttpOnly; Secure; SameSite=None`).
- **It depended on the browser.** Safari, Brave and private windows block third-party cookies; other configurations accept them.
- **The symptom appeared one step later.** The failing request was not the login but the next one, `GET /api/auth/me`, which arrived without a cookie and got a 401. `api.js` then did its job and returned to the login page.

**Root cause.** The page was served from `vercel.app` and the API from `onrender.com`. For the browser the session cookie belonged to a third party, so it was discarded without telling the page.

**Fix (commit `b88456a`, PR #18).** A rewrite rule in `frontend/vercel.json` forwards `/api/*` to Render, and `config.js` uses the relative path `/api` in production. The browser now sees a single site. The change was a few lines long; the work was in finding the cause.

**What we learned.** ADR 4 had described this exact failure and its solution six weeks earlier, but we treated it as a note and not as a task. A risk written in an ADR needs an owner and a check. We should also have deployed a minimal login in the first weeks, because some defects only exist in the real environment.

**Other bugs that took time**

<div class="compact dense">

| Bug | Why it was difficult | Fix |
|---|---|---|
| CI stopped running between 15 and 19 November | A wrong indentation made `ci.yml` invalid. GitHub ran **no jobs**, so no test appeared as failed | Indentation corrected and test database seeded (`31d3392`) |
| A database test could fail depending on the time of day | It created a slot "24 hours from now", which overlapped a slot of the test data when CI ran around 11:00 UTC | Each test creates its own tutor (`2d5bf42`) |
| One 93 kB registration request blocked the API for about 6 seconds | A regular expression with quadratic cost ran before the email length was checked | Length checked first: 40 ms (`afa9c3f`) |

</div>

### 6.3.2 Management Bottleneck: Dependencies and Late Integration

**When the team struggled.** Coordination was hardest in two moments of Phase 2: its start (19 to 30 October) and its last ten days (10 to 20 November).

<div class="compact dense">

| Date | What happened | Effect |
|---|---|---|
| 19 Oct | Two versions of the project skeleton were prepared in parallel (PRs #2 and #3, and PR #4) | One was closed without merging: duplicated effort |
| 21–22 Oct | The first versions of P2 and P3 went straight to `main`, without a Pull Request, and the CI failed | The review found missing migrations and constraints in the schema on which P3, P4 and P5 depended |
| 30 Oct | The corrected schema (PR #6) was merged, eight days after the PR was opened | Authentication could only be completed that day |
| 10–15 Nov | The booking backend was developed and merged (PR #13) | Its frontend and P5 had to wait for it |
| 19 Nov | The booking frontend, P5 and the accessibility review were merged on the same day (PRs #14 to #16) | One day of margin before the deadline |
| 21 Nov | The first deployment showed the cookie problem and the missing subject catalogue | Both were corrected after the Phase 2 deadline |

</div>

**Root causes**

1. **The work was divided by module, but the modules formed a chain.** The schema blocked authentication, which blocked bookings, which blocked notifications. A delay at the start reached everyone.
2. **We agreed on tasks but not on interfaces.** The first P3 draft used a column that the schema did not have (`full_name`) and read the token from a header that ADR 4 had rejected.
3. **The review rule was not enforced.** We had agreed that another member would review each Pull Request, yet none of the 34 merged ones has a review recorded on GitHub. The protection of `main` was only activated on 21 November.
4. **The load was uneven.** One account made 59 of the 79 commits and most of the integration work. This helped to meet the deadline, but it created risk R7.

**What worked.** The shared status document gave everyone the same picture of what was missing. The written reviews turned vague comments into a checklist. From 30 October, one branch per feature with automatic tests kept the changes separate and traceable.

**What we would do differently**

<div class="compact dense">

| Action | Problem it prevents |
|---|---|
| Agree on the database schema and API contracts together in the first week, before dividing the modules | Drafts that do not fit each other |
| Deploy a minimal version (login and one page) at the start of implementation | Defects that only appear in production |
| Protect `main` and require a review from the first day | Direct commits and unreviewed code |
| Set an internal deadline one week before the official one | Integration on the last day |
| Divide the work by complete use case, with two people per critical module | Long waits and knowledge held by one person |

</div>

## 6.4 Individual Contribution

The lists below come from the Git history (79 commits, merges excluded). Later refactoring moved some code to new files, so a module is listed under the member who created it, and important extensions by another member are mentioned. The commit count measures activity in the repository, not effort: it does not show meetings, reviews in person or work integrated from another member's account.

| Member | Area | Commits |
|---|---|---|
| **Gabriel Kaakedjian Moradei** | P1 Structure and integration, P3 Authentication and administration, P5 Notifications and history, frontend, deployment, quality | 59 |
| **Kevin Rojas Cuya** | P4 Bookings and availability (backend) | 12 |
| **Diego Hernández-Briz Martín** | P2 Database and tutor search (backend), requirements | 6 |
| **Alex Duran** | Architecture decisions of Phase 1 | 2 |
| **Alberto Gonzalez Olmedo** | P5 Notifications and history (shared) | See 6.4.5 |

### 6.4.1 Gabriel Kaakedjian Moradei

- **Project structure (P1):** `app.js`, `server.js`, `config/env.js`, `config/db.js`, `errorHandler.js`, `AppError.js`, the health module, `ci.yml` and `render.yaml`.
- **Authentication and administration (P3; CU-01, CU-02, CU-13, CU-14):** `authService`, `adminService`, `userRepository`, `adminRepository`, `auditLogRepository`, `authMiddleware` (`verifyJWT`, `requireRole`) and `csrfMiddleware`.
- **Notifications and history (P5; CU-10, CU-11, CU-12):** `NotificationService`, the Brevo, SendGrid and console providers, `templates.js`, `reminderScheduler.js`, notes and ratings.
- **Frontend:** the eight pages with their modules, such as `api.js`, `session.js`, `tutors.js`, `availability.js`, `dashboard.js` and `admin.js`, and the accessibility review.
- **Extensions to P2 and P4:** migrations 003 to 006, accent-insensitive search, session types, the limit of three active bookings, and `availabilityRepository` (split from Kevin's repository).
- **Operations and quality:** deployment, Supabase migration, real-database and system tests, load test, ZAP scan, static analysis (5.3).
- **Documents:** 4.1, 4.3.1, 4.3.3, 4.4, Section 5 and the PDF tool.

### 6.4.2 Kevin Rojas Cuya

- **Use cases:** backend of CU-04 (publish availability), CU-05 (block a slot), CU-07 (tutor calendar), CU-08 (book) and CU-09 (cancel).
- **Modules:** `bookingService`, `appointmentRepository` (transactions with `FOR UPDATE`), `appointmentController`, `appointmentRoutes`, and the availability endpoint in `tutorController`.
- **Rules:** two hours of notice (BR-CONF-01), late cancellation (BR-CONF-02) and one-hour blocks (BR-CONF-03).
- **Tests:** `bookingConcurrency`, `bookingAdvanceNotice`, `appointmentCancellation`, `appointmentRoutes`, `availabilityPublication`, `availabilityBlocking` and `availabilityCalendar`; PostgreSQL in the CI workflow.
- **Documents:** Section 4.3.2 (Repository pattern) and the module notes `p4-bookings.md`.

### 6.4.3 Diego Hernández-Briz Martín

- **Database:** migrations `001_initial_schema.sql` (tables, types, constraints and triggers) and `002_add_indexes.sql`, the migration runner `migrate.js`, and the test data (`seed.js`, `seeds.sql`).
- **Use cases:** backend of CU-03 (tutor profile) and CU-06 (tutor search).
- **Modules:** `tutorService`, `tutorRepository`, `tutorController`, `tutorRoutes`, the subject module (`subjectService`, `subjectRepository`, `subjectController`, `subjectRoutes`) and `validators.js`.
- **Tests:** `tutorService`, `tutorRepository` and `tutorRoutes`.
- **Documents:** Section 2 (requirements, Phase 1) and Section 4.2 (database schema).

### 6.4.4 Alex Duran

- **Architecture decisions:** first version of the Phase 1 ADR document, with the decisions on the JWT cookie, the calendar library and the email provider (ADRs 4, 5 and 6 in the final numbering).
- **Project structure:** an initial proposal for the backend structure (PRs #2 and #3), closed in favour of PR #4.

### 6.4.5 Alberto Gonzalez Olmedo

- **Notifications and history (P5):** took part in the module for reminders (CU-10), the dashboard (CU-11), and notes and ratings (CU-12), shared with Gabriel.
- **Traceability:** the module was committed from Gabriel's account (PR #15), so the Git history does not show Alberto's part separately.

## 6.5 Conclusion

UniMentor was delivered with its 14 use cases, deployed at no cost and covered by 330 automated tests. The technical decisions held up well: the main risk, double booking, is prevented by the database itself, and the external services could be replaced without rewriting the business logic. The weaker side was coordination. Integration came late, reviews were agreed but not recorded, and too much of the work depended on one person. If we started again, we would keep the architecture and change the way we worked: shared contracts first, an early deployment, and mandatory reviews from the first day.
