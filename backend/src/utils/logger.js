// The only module that writes to the process output (PMD AvoidConsoleStatements, ESLint
// no-console; Phase 3, section 5.3). Every line carries an ISO timestamp and a level, so the
// Render log can be searched and filtered, and LOG_LEVEL can quiet it without a code change.
//
//   logger.info('[reminders] scheduler started')
//   -> 2026-12-11T09:30:00.000Z INFO  [reminders] scheduler started
//
// An Error is written as its message, plus the stack trace outside production. The stack
// is not needed in the production log and can carry file paths and query text.
/* eslint-disable no-console -- this module is the single sanctioned console writer */

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
// Method names, looked up on every call so that a test's jest.spyOn(console, ...) sees the line.
const WRITERS = { debug: 'log', info: 'log', warn: 'warn', error: 'error' };
const isProduction = process.env.NODE_ENV === 'production';

function threshold() {
  return LEVELS[process.env.LOG_LEVEL] ?? LEVELS.info;
}

function formatPart(value) {
  if (value instanceof Error) {
    return isProduction || !value.stack ? `${value.name}: ${value.message}` : value.stack;
  }
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function write(level, parts) {
  if (LEVELS[level] < threshold()) {
    return;
  }
  const text = parts.map(formatPart).join(' ');
  console[WRITERS[level]](`${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${text}`);
}

module.exports = {
  debug: (...parts) => write('debug', parts),
  info: (...parts) => write('info', parts),
  warn: (...parts) => write('warn', parts),
  error: (...parts) => write('error', parts),
};
