// ConcreteStrategy for development and tests (section 4.3.3): it "sends" a message by
// writing it to the log. Selected whenever SENDGRID_API_KEY is not set, so a developer's
// machine can never send real email. It keeps the last messages in memory, which lets
// tests check what would have been sent.
const logger = require('../../utils/logger');

class ConsoleProvider {
  constructor({ silent = false, keep = 50 } = {}) {
    this.silent = silent;
    this.keep = keep;
    this.sent = [];
    this.name = 'console';
  }

  // Same contract as the real providers (a Promise), but nothing to wait for.
  send(message) {
    this.sent.push(message);
    if (this.sent.length > this.keep) {
      this.sent.shift();
    }
    if (!this.silent) {
      logger.info(`[email] to=${message.to} subject="${message.subject}"\n${message.text}\n`);
    }
    return Promise.resolve();
  }
}

module.exports = ConsoleProvider;
