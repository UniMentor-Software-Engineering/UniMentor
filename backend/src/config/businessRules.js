// The business rules of Phase 1 (section 2, BR-CONF-01..05) and the limits of the use cases,
// in one place (Phase 3, section 5.3, warning 3). Services, repositories and their SQL read
// them from here, so changing a rule is a one-line change and the JavaScript checks and the
// SQL filters cannot disagree.
//
// The frontend keeps its own copy of LATE_CANCELLATION_HOURS (frontend/js/dashboard.js) only to
// warn the user before they confirm; the backend decides.

const MS_PER_MINUTE = 60 * 1000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;

const rules = {
  // BR-CONF-01: a session must be booked at least 2 hours before it starts (CU-07, CU-08 A3).
  BOOKING_NOTICE_HOURS: 2,
  // BR-CONF-02: cancelling with less than 4 hours' notice is a late cancellation (CU-09 A1).
  LATE_CANCELLATION_HOURS: 4,
  // BR-CONF-03: every slot and session is one 60-minute block (CU-04).
  SESSION_MINUTES: 60,
  // BR-CONF-04: a student holds at most 3 active appointments (CU-08 A2).
  MAX_ACTIVE_APPOINTMENTS: 3,
  // CU-10: reminders go out for sessions starting within the next 24 hours.
  REMINDER_WINDOW_HOURS: 24,
  // CU-02: 5 consecutive failed logins lock the account for 15 minutes.
  MAX_FAILED_LOGINS: 5,
  LOCK_MINUTES: 15,
  // CU-01: passwords have at least 8 characters, with letters and digits.
  PASSWORD_MIN_LENGTH: 8,
  // CU-12: a rating is a whole number of stars from 1 to 5.
  RATING_MIN: 1,
  RATING_MAX: 5,
};

// "INTERVAL 'n hours'" for the SQL filters. Built once from the numbers above (never from user
// input), so the queries keep their bind parameters unchanged.
function sqlHours(hours) {
  if (!Number.isInteger(hours) || hours < 0) {
    throw new Error(`Invalid number of hours for an SQL interval: ${hours}`);
  }
  return `INTERVAL '${hours} hours'`;
}

module.exports = Object.freeze({
  ...rules,
  MS_PER_MINUTE,
  MS_PER_HOUR,
  SESSION_MS: rules.SESSION_MINUTES * MS_PER_MINUTE,
  BOOKING_NOTICE_SQL: sqlHours(rules.BOOKING_NOTICE_HOURS),
  LATE_CANCELLATION_SQL: sqlHours(rules.LATE_CANCELLATION_HOURS),
  REMINDER_WINDOW_SQL: sqlHours(rules.REMINDER_WINDOW_HOURS),
  sqlHours,
});
