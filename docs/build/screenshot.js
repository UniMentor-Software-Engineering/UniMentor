// Screenshots of tool output for the documentation (Phase 3, section 5.3).
//
//   Terminal output saved to a text file, drawn as a terminal window:
//     node screenshot.js terminal "<command shown in the title bar>" output.txt image.png
//   An HTML report (for example PMD's -f html), as Chrome renders it:
//     node screenshot.js html report.html image.png
//
// The text is the tool's real output, unchanged; only the colours are added (errors red,
// warnings amber, file names bold), as a terminal would show them. Lines wider than the
// window wrap, as in a terminal, instead of being cut.
// Chrome or Edge must be installed. Set CHROME_PATH if it is not in a standard location.
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const BROWSER_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

function escapeHtml(text) {
  return text.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
}

function colour(line) {
  const safe = escapeHtml(line);
  if (/^\s*\d+:\d+\s+error\b/.test(line) || /✖|✕|\bFAIL\b|problems found|Exception/.test(line)) {
    return `<span class="err">${safe}</span>`;
  }
  if (/^\s*\d+:\d+\s+warning\b/.test(line) || /\tAvoid|\tIfStmts|\tGlobalVariable/.test(line)) {
    return `<span class="warn">${safe}</span>`;
  }
  if (/✓|\bPASS\b|passed/.test(line)) {
    return `<span class="ok">${safe}</span>`;
  }
  if (/^(\/|[A-Za-z]:\\|src\/)/.test(line)) {
    return `<span class="file">${safe}</span>`;
  }
  return safe;
}

function terminalPage(title, text) {
  const body = text.replace(/\s+$/, '').split('\n').map(colour).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body { margin: 0; padding: 16px; background: #e9edf2; font-family: Menlo, Consolas, monospace; }
    .window { width: max-content; min-width: 760px; max-width: 1500px; border-radius: 8px; overflow: hidden;
              box-shadow: 0 6px 20px rgba(0,0,0,.25); background: #1e1f24; }
    .bar { background: #33353d; color: #c9ccd3; font-size: 12px; padding: 8px 12px; display: flex; gap: 8px; align-items: center; }
    .dot { width: 11px; height: 11px; border-radius: 50%; display: inline-block; }
    pre { margin: 0; padding: 14px 16px; color: #d7dae0; font-size: 12.5px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; }
    .err { color: #ff7b72; } .warn { color: #e3b341; } .ok { color: #7ee787; } .file { color: #ffffff; font-weight: 700; }
  </style></head><body><div class="window">
    <div class="bar"><span class="dot" style="background:#ff5f56"></span><span class="dot" style="background:#ffbd2e"></span>
    <span class="dot" style="background:#27c93f"></span><span>${escapeHtml(title)}</span></div>
    <pre>${body}</pre></div></body></html>`;
}

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  const executablePath = BROWSER_CANDIDATES.find((candidate) => fs.existsSync(candidate));
  if (!executablePath) {
    throw new Error('Chrome/Edge not found. Set the CHROME_PATH environment variable.');
  }
  const browser = await puppeteer.launch({ executablePath });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1100, height: 600, deviceScaleFactor: 2 });
    let output;
    if (mode === 'terminal') {
      const [title, input, image] = args;
      output = image;
      await page.setContent(terminalPage(title, fs.readFileSync(input, 'utf8')));
      const window = await page.$('.window');
      await window.screenshot({ path: path.resolve(output) });
    } else if (mode === 'html') {
      const [input, image] = args;
      output = image;
      await page.goto(`file://${path.resolve(input)}`);
      await page.screenshot({ path: path.resolve(output), fullPage: true });
    } else {
      throw new Error('Usage: node screenshot.js terminal "<title>" <in.txt> <out.png> | html <in.html> <out.png>');
    }
    console.log(`Written ${output}`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
