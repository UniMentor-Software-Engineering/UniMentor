// Unit tests for the modules added by the Phase 3 static-analysis fixes (section 5.3):
// the single logger (warning 4) and the business rules in one place (warning 3).
const logger = require('../../src/utils/logger');
const rules = require('../../src/config/businessRules');

describe('logger (PMD AvoidConsoleStatements)', () => {
  const savedLevel = process.env.LOG_LEVEL;
  afterEach(() => {
    jest.restoreAllMocks();
    process.env.LOG_LEVEL = savedLevel;
    if (savedLevel === undefined) {
      delete process.env.LOG_LEVEL;
    }
  });

  it('writes one line with an ISO timestamp and the level', () => {
    const out = jest.spyOn(console, 'log').mockImplementation(() => {});
    logger.info('[reminders] scheduler started');
    expect(out).toHaveBeenCalledTimes(1);
    expect(out.mock.calls[0][0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z INFO {2}\[reminders\] scheduler started$/);
  });

  it('sends warnings and errors to the matching console stream', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    logger.warn('careful');
    logger.error('broken');
    expect(warn.mock.calls[0][0]).toContain('WARN  careful');
    expect(error.mock.calls[0][0]).toContain('ERROR broken');
  });

  it('writes an Error with its stack outside production', () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    logger.error('GET /api/x failed:', new Error('boom'));
    const line = error.mock.calls[0][0];
    expect(line).toContain('GET /api/x failed: Error: boom');
    expect(line).toContain('qualityRefactor.test.js');
  });

  it('serializes objects as JSON', () => {
    const out = jest.spyOn(console, 'log').mockImplementation(() => {});
    logger.info('details', { sent: 2 });
    expect(out.mock.calls[0][0]).toContain('details {"sent":2}');
  });

  it('drops lines below LOG_LEVEL', () => {
    process.env.LOG_LEVEL = 'error';
    const out = jest.spyOn(console, 'log').mockImplementation(() => {});
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    logger.info('hidden');
    logger.debug('hidden too');
    logger.error('shown');
    expect(out).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
  });
});

describe('businessRules (one source for BR-CONF-01..05)', () => {
  it('holds the Phase 1 values', () => {
    expect(rules.BOOKING_NOTICE_HOURS).toBe(2); // BR-CONF-01
    expect(rules.LATE_CANCELLATION_HOURS).toBe(4); // BR-CONF-02
    expect(rules.SESSION_MINUTES).toBe(60); // BR-CONF-03
    expect(rules.MAX_ACTIVE_APPOINTMENTS).toBe(3); // BR-CONF-04
    expect(rules.MAX_FAILED_LOGINS).toBe(5); // CU-02
    expect(rules.LOCK_MINUTES).toBe(15); // CU-02
    expect(rules.SESSION_MS).toBe(60 * 60 * 1000);
  });

  it('builds the SQL intervals from the same numbers', () => {
    expect(rules.BOOKING_NOTICE_SQL).toBe("INTERVAL '2 hours'");
    expect(rules.LATE_CANCELLATION_SQL).toBe("INTERVAL '4 hours'");
    expect(rules.REMINDER_WINDOW_SQL).toBe("INTERVAL '24 hours'");
  });

  it('only accepts whole, non-negative hours in an SQL interval', () => {
    expect(() => rules.sqlHours('2; DROP TABLE users')).toThrow('Invalid number of hours');
    expect(() => rules.sqlHours(-1)).toThrow('Invalid number of hours');
    expect(() => rules.sqlHours(1.5)).toThrow('Invalid number of hours');
  });

  it('cannot be changed at run time', () => {
    expect(Object.isFrozen(rules)).toBe(true);
  });
});
