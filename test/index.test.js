'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { run, __private } = require('../dist/index.js');

function parseOutputFile(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const lines = text.split('\n');
  const result = {};
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) {
      continue;
    }

    const heredocIndex = line.indexOf('<<');
    if (heredocIndex > 0) {
      const key = line.slice(0, heredocIndex);
      const delimiter = line.slice(heredocIndex + 2);
      const valueLines = [];
      i += 1;

      while (i < lines.length && lines[i] !== delimiter) {
        valueLines.push(lines[i]);
        i += 1;
      }

      result[key] = valueLines.join('\n');
      continue;
    }

    const index = line.indexOf('=');
    if (index <= 0) {
      continue;
    }

    const key = line.slice(0, index);
    const value = line.slice(index + 1);
    result[key] = value;
  }

  return result;
}

async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function withActionEnv(values, fn) {
  const previous = new Map();

  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    process.env[key] = value;
  }

  try {
    await fn();
  } finally {
    for (const [key, oldValue] of previous.entries()) {
      if (oldValue === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = oldValue;
      }
    }
  }
}

async function captureConsole(fn) {
  const originalLog = console.log;
  const originalWarn = console.warn;
  const lines = [];

  console.log = (...args) => {
    lines.push(args.join(' '));
  };

  console.warn = (...args) => {
    lines.push(args.join(' '));
  };

  try {
    await fn();
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }

  return lines;
}

test('parseTagsInput supports csv/newline/json', () => {
  assert.deepEqual(__private.parseTagsInput('smoke, regression'), ['smoke', 'regression']);
  assert.deepEqual(__private.parseTagsInput('smoke\ncritical\nsmoke'), ['smoke', 'critical']);
  assert.deepEqual(__private.parseTagsInput('["smoke", "critical"]'), ['smoke', 'critical']);
});

test('readConfig accepts instruction-only mode', async () => {
  await withActionEnv({
    INPUT_API_KEY: 'test-key',
    INPUT_PROJECT_SLUG: 'my-app',
    INPUT_ENVIRONMENT_KEY: 'production',
    INPUT_INSTRUCTION: 'Summarize release risk and propose tests.',
    INPUT_PROCESS_SLUG: '',
    INPUT_TAGS: '',
    INPUT_API_URL: 'https://api.certyn.test'
  }, async () => {
    const config = __private.readConfig();

    assert.equal(config.instruction, 'Summarize release risk and propose tests.');
    assert.equal(config.processSlug, '');
    assert.deepEqual(config.tags, []);
  });
});

test('readConfig requires environment_key', async () => {
  await withActionEnv({
    INPUT_API_KEY: 'test-key',
    INPUT_PROJECT_SLUG: 'my-app',
    INPUT_INSTRUCTION: 'Run smoke.',
    INPUT_API_URL: 'https://api.certyn.test'
  }, async () => {
    assert.throws(() => __private.readConfig(), /environment_key' is required/);
  });
});

test('readConfig rejects empty execution request', async () => {
  await withActionEnv({
    INPUT_API_KEY: 'test-key',
    INPUT_PROJECT_SLUG: 'my-app',
    INPUT_ENVIRONMENT_KEY: 'production',
    INPUT_INSTRUCTION: '',
    INPUT_PROCESS_SLUG: '',
    INPUT_TAGS: '',
    INPUT_API_URL: 'https://api.certyn.test'
  }, async () => {
    assert.throws(() => __private.readConfig(), /Provide 'instruction'/);
  });
});

test('run succeeds and emits outputs for completed successful run', async () => {
  let pollCount = 0;

  await withServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/api/ci/runs') {
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        runId: 'run_123',
        testCaseCount: 4,
        statusUrl: 'http://localhost/status-not-used',
        appUrl: 'https://app.certyn.io/app/project/staging/tickets/run_123'
      }));
      return;
    }

    if (req.method === 'GET' && req.url === '/api/ci/runs/run_123') {
      pollCount += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });

      if (pollCount === 1) {
        res.end(JSON.stringify({
          runId: 'run_123',
          state: 'in_progress',
          failed: 0,
          blocked: 0,
          pending: 4,
          retryAfterSeconds: 1
        }));
        return;
      }

      res.end(JSON.stringify({
        runId: 'run_123',
        state: 'completed',
        conclusion: 'success',
        total: 4,
        passed: 4,
        failed: 0,
        blocked: 0,
        pending: 0,
        skipped: 0,
        appUrl: 'https://app.certyn.io/app/project/staging/tickets/run_123',
        retryAfterSeconds: 0
      }));
      return;
    }

    if (req.method === 'POST' && req.url === '/api/ci/runs/run_123/cancel') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  }, async (baseUrl) => {
    const outputFile = path.join(os.tmpdir(), `certyn-action-output-${Date.now()}.txt`);
    const summaryFile = path.join(os.tmpdir(), `certyn-action-summary-${Date.now()}.md`);
    fs.writeFileSync(outputFile, '', 'utf8');
    fs.writeFileSync(summaryFile, '', 'utf8');

    const logs = await captureConsole(async () => {
      await withActionEnv({
        INPUT_API_KEY: 'test-key',
        INPUT_PROJECT_SLUG: 'my-app',
        INPUT_ENVIRONMENT_KEY: 'production',
        INPUT_PROCESS_SLUG: 'smoke-suite',
        INPUT_API_URL: baseUrl,
        INPUT_WAIT_FOR_COMPLETION: 'true',
        INPUT_TIMEOUT_SECONDS: '20',
        INPUT_INITIAL_POLL_INTERVAL_SECONDS: '1',
        INPUT_MAX_POLL_INTERVAL_SECONDS: '2',
        INPUT_HTTP_MAX_ATTEMPTS: '2',
        GITHUB_OUTPUT: outputFile,
        GITHUB_STEP_SUMMARY: summaryFile,
        GITHUB_RUN_ID: '100',
        GITHUB_RUN_ATTEMPT: '1',
        GITHUB_JOB: 'test-job'
      }, async () => {
        await run();
      });
    });

    const outputs = parseOutputFile(outputFile);
    assert.equal(outputs.run_id, 'run_123');
    assert.equal(outputs.state, 'completed');
    assert.equal(outputs.conclusion, 'success');
    assert.equal(outputs.failed, '0');
    assert.equal(outputs.blocked, '0');
    assert.equal(outputs.idempotency_replayed, 'false');

    const joinedLogs = logs.join('\n');
    assert.match(joinedLogs, /Run created: run_123/);
    assert.match(joinedLogs, /Status URL: http:\/\/localhost\/status-not-used/);
    assert.match(joinedLogs, /Waiting for completion/);
    assert.match(joinedLogs, /Still running after .*4 pending\./);
    assert.doesNotMatch(joinedLogs, /poll=1 state=/);
  });
});

test('run creates instruction-only request when no process or tags are provided', async () => {
  let createPayload = null;

  await withServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/api/ci/runs') {
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        body += chunk;
      }

      createPayload = JSON.parse(body);

      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        runId: 'run_instruction',
        testCaseCount: 0,
        statusUrl: 'http://localhost/status-not-used',
        conversationId: 'conv_123'
      }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  }, async (baseUrl) => {
    const outputFile = path.join(os.tmpdir(), `certyn-action-output-${Date.now()}-instruction.txt`);
    const summaryFile = path.join(os.tmpdir(), `certyn-action-summary-${Date.now()}-instruction.md`);
    fs.writeFileSync(outputFile, '', 'utf8');
    fs.writeFileSync(summaryFile, '', 'utf8');

    await withActionEnv({
      INPUT_API_KEY: 'test-key',
      INPUT_PROJECT_SLUG: 'my-app',
      INPUT_ENVIRONMENT_KEY: 'production',
      INPUT_INSTRUCTION: 'Bump staging to this SHA, inspect changes, and propose new test cases.',
      INPUT_PROCESS_SLUG: '',
      INPUT_TAGS: '',
      INPUT_API_URL: baseUrl,
      INPUT_WAIT_FOR_COMPLETION: 'false',
      INPUT_HTTP_MAX_ATTEMPTS: '2',
      GITHUB_OUTPUT: outputFile,
      GITHUB_STEP_SUMMARY: summaryFile,
      GITHUB_RUN_ID: '101',
      GITHUB_RUN_ATTEMPT: '1',
      GITHUB_JOB: 'ask-certyn'
    }, async () => {
      await run();
    });

    assert.equal(createPayload.projectSlug, 'my-app');
    assert.equal(createPayload.instruction, 'Bump staging to this SHA, inspect changes, and propose new test cases.');
    assert.equal(Object.hasOwn(createPayload, 'processSlug'), false);
    assert.equal(Object.hasOwn(createPayload, 'tags'), false);

    const outputs = parseOutputFile(outputFile);
    assert.equal(outputs.run_id, 'run_instruction');
    assert.equal(outputs.conversation_id, 'conv_123');
    assert.equal(outputs.test_case_count, '0');
  });
});

test('run infers commit message title from the push event payload', async () => {
  let createPayload = null;

  await withServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/api/ci/runs') {
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        body += chunk;
      }
      createPayload = JSON.parse(body);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ runId: 'run_commitmsg', testCaseCount: 0, statusUrl: 'http://localhost/x' }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  }, async (baseUrl) => {
    const outputFile = path.join(os.tmpdir(), `certyn-action-output-${Date.now()}-commitmsg.txt`);
    const eventFile = path.join(os.tmpdir(), `certyn-action-event-${Date.now()}.json`);
    fs.writeFileSync(outputFile, '', 'utf8');
    fs.writeFileSync(eventFile, JSON.stringify({
      head_commit: { message: 'ci: upload Playwright results via action\n\nbody line' }
    }), 'utf8');

    await withActionEnv({
      INPUT_API_KEY: 'test-key',
      INPUT_PROJECT_SLUG: 'my-app',
      INPUT_ENVIRONMENT_KEY: 'production',
      INPUT_PROCESS_SLUG: 'smoke-suite',
      INPUT_API_URL: baseUrl,
      INPUT_WAIT_FOR_COMPLETION: 'false',
      INPUT_HTTP_MAX_ATTEMPTS: '2',
      GITHUB_OUTPUT: outputFile,
      GITHUB_EVENT_PATH: eventFile,
      GITHUB_RUN_ID: '202',
      GITHUB_RUN_ATTEMPT: '1',
      GITHUB_JOB: 'certyn-run'
    }, async () => {
      await run();
    });

    // Full message is sent; the backend trims it to the first line for display.
    assert.equal(createPayload.commitMessage, 'ci: upload Playwright results via action\n\nbody line');
  });
});

test('setOutput uses heredoc format for multiline values', async () => {
  const outputFile = path.join(os.tmpdir(), `certyn-action-output-${Date.now()}-multiline.txt`);
  fs.writeFileSync(outputFile, '', 'utf8');

  await withActionEnv({
    GITHUB_OUTPUT: outputFile
  }, async () => {
    __private.setOutput('conversation_response', 'Line one\nLine two');
  });

  const raw = fs.readFileSync(outputFile, 'utf8');
  assert.match(raw, /^conversation_response<<certyn_output\nLine one\nLine two\ncertyn_output\n$/);

  const outputs = parseOutputFile(outputFile);
  assert.equal(outputs.conversation_response, 'Line one\nLine two');
});

test('run fails when blocked is non-zero and fail_on_blocked=true', async () => {
  await withServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/api/ci/runs') {
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        runId: 'run_blocked',
        testCaseCount: 2,
        statusUrl: 'http://localhost/status-not-used'
      }));
      return;
    }

    if (req.method === 'GET' && req.url === '/api/ci/runs/run_blocked') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        runId: 'run_blocked',
        state: 'completed',
        conclusion: 'action_required',
        total: 2,
        passed: 1,
        failed: 0,
        blocked: 1,
        pending: 0,
        skipped: 0,
        retryAfterSeconds: 0
      }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  }, async (baseUrl) => {
    const outputFile = path.join(os.tmpdir(), `certyn-action-output-${Date.now()}-blocked.txt`);
    const summaryFile = path.join(os.tmpdir(), `certyn-action-summary-${Date.now()}-blocked.md`);
    fs.writeFileSync(outputFile, '', 'utf8');
    fs.writeFileSync(summaryFile, '', 'utf8');

    await withActionEnv({
      INPUT_API_KEY: 'test-key',
      INPUT_PROJECT_SLUG: 'my-app',
      INPUT_ENVIRONMENT_KEY: 'production',
      INPUT_PROCESS_SLUG: 'smoke-suite',
      INPUT_API_URL: baseUrl,
      INPUT_WAIT_FOR_COMPLETION: 'true',
      INPUT_TIMEOUT_SECONDS: '20',
      INPUT_INITIAL_POLL_INTERVAL_SECONDS: '1',
      INPUT_MAX_POLL_INTERVAL_SECONDS: '2',
      INPUT_HTTP_MAX_ATTEMPTS: '2',
      GITHUB_OUTPUT: outputFile,
      GITHUB_STEP_SUMMARY: summaryFile
    }, async () => {
      await assert.rejects(async () => {
        await run();
      }, /action-required/i);
    });
  });
});

test('run surfaces agent verdict as outputs and summary', async () => {
  await withServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/api/ci/runs') {
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        runId: 'run_verdict',
        testCaseCount: 0,
        statusUrl: 'http://localhost/status-not-used'
      }));
      return;
    }

    if (req.method === 'GET' && req.url === '/api/ci/runs/run_verdict') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        runId: 'run_verdict',
        state: 'completed',
        conclusion: 'success',
        total: 1,
        passed: 1,
        failed: 0,
        blocked: 0,
        pending: 0,
        skipped: 0,
        retryAfterSeconds: 0,
        verdictOutcome: 'passed',
        verdictSummary: 'Home page loaded and version bumped to 1.1.42.'
      }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  }, async (baseUrl) => {
    const outputFile = path.join(os.tmpdir(), `certyn-action-output-${Date.now()}-verdict.txt`);
    const summaryFile = path.join(os.tmpdir(), `certyn-action-summary-${Date.now()}-verdict.md`);
    fs.writeFileSync(outputFile, '', 'utf8');
    fs.writeFileSync(summaryFile, '', 'utf8');

    await withActionEnv({
      INPUT_API_KEY: 'test-key',
      INPUT_PROJECT_SLUG: 'my-app',
      INPUT_ENVIRONMENT_KEY: 'production',
      INPUT_PROCESS_SLUG: 'smoke-suite',
      INPUT_API_URL: baseUrl,
      INPUT_WAIT_FOR_COMPLETION: 'true',
      INPUT_TIMEOUT_SECONDS: '20',
      INPUT_INITIAL_POLL_INTERVAL_SECONDS: '1',
      INPUT_MAX_POLL_INTERVAL_SECONDS: '2',
      INPUT_HTTP_MAX_ATTEMPTS: '2',
      GITHUB_OUTPUT: outputFile,
      GITHUB_STEP_SUMMARY: summaryFile
    }, async () => {
      await run();
    });

    const outputs = parseOutputFile(outputFile);
    assert.equal(outputs.verdict_outcome, 'passed');
    assert.equal(outputs.verdict_summary, 'Home page loaded and version bumped to 1.1.42.');

    const summary = fs.readFileSync(summaryFile, 'utf8');
    assert.match(summary, /Agent verdict:.*passed.*Home page loaded/);
  });
});

test('readConfig requires suite in upload mode', async () => {
  await withActionEnv({
    INPUT_API_KEY: 'test-key',
    INPUT_PROJECT_SLUG: 'my-app',
    INPUT_ENVIRONMENT_KEY: 'production',
    INPUT_RESULTS_FILE: '/tmp/does-not-matter.json',
    INPUT_API_URL: 'https://api.certyn.test'
  }, async () => {
    assert.throws(() => __private.readConfig(), /'suite' is required/);
  });
});

test('run uploads results with correct content-type and body', async () => {
  const reportFile = path.join(os.tmpdir(), `certyn-report-${Date.now()}.json`);
  const reportBody = JSON.stringify({ suites: [{ title: 'checkout' }], errors: [] });
  fs.writeFileSync(reportFile, reportBody, 'utf8');

  let received = null;

  await withServer(async (req, res) => {
    if (req.method === 'POST' && req.url.startsWith('/api/ci/results')) {
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        body += chunk;
      }

      received = {
        url: req.url,
        contentType: req.headers['content-type'],
        apiKey: req.headers['x-api-key'],
        body
      };

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        runId: 'run_upload',
        total: 3,
        passed: 2,
        failed: 1,
        skipped: 0,
        hasFailures: true,
        statusUrl: 'http://localhost/status',
        appUrl: 'http://localhost/app'
      }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  }, async (baseUrl) => {
    const outputFile = path.join(os.tmpdir(), `certyn-action-output-${Date.now()}-upload.txt`);
    fs.writeFileSync(outputFile, '', 'utf8');

    await withActionEnv({
      INPUT_API_KEY: 'test-key',
      INPUT_PROJECT_SLUG: 'my-app',
      INPUT_ENVIRONMENT_KEY: 'production',
      INPUT_RESULTS_FILE: reportFile,
      INPUT_RESULTS_FORMAT: 'playwright',
      INPUT_SUITE: 'playwright-e2e',
      INPUT_SUITE_NAME: 'Playwright E2E',
      INPUT_FAIL_ON_FAILED: 'false',
      INPUT_COMMIT_MESSAGE: 'fix: expired card message',
      INPUT_API_URL: baseUrl,
      INPUT_HTTP_MAX_ATTEMPTS: '2',
      GITHUB_OUTPUT: outputFile
    }, async () => {
      await run();
    });

    assert.ok(received, 'server received the upload');
    assert.equal(received.contentType, 'application/json');
    assert.equal(received.apiKey, 'test-key');
    assert.equal(received.body, reportBody);
    assert.match(received.url, /projectSlug=my-app/);
    assert.match(received.url, /suite=playwright-e2e/);
    assert.match(received.url, /format=playwright/);
    assert.match(received.url, /environmentKey=production/);
    assert.match(received.url, /commitMessage=fix%3A\+expired\+card\+message/);

    const outputs = parseOutputFile(outputFile);
    assert.equal(outputs.run_id, 'run_upload');
    assert.equal(outputs.total, '3');
    assert.equal(outputs.passed, '2');
    assert.equal(outputs.failed, '1');
    assert.equal(outputs.conclusion, 'failure');
  });

  fs.rmSync(reportFile, { force: true });
});

test('run fails upload when fail_on_failed and failures present', async () => {
  const reportFile = path.join(os.tmpdir(), `certyn-report-fail-${Date.now()}.json`);
  fs.writeFileSync(reportFile, JSON.stringify({ suites: [] }), 'utf8');

  await withServer(async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ runId: 'run_x', total: 1, passed: 0, failed: 1, skipped: 0, hasFailures: true }));
  }, async (baseUrl) => {
    const outputFile = path.join(os.tmpdir(), `certyn-out-fail-${Date.now()}.txt`);
    fs.writeFileSync(outputFile, '', 'utf8');

    await withActionEnv({
      INPUT_API_KEY: 'test-key',
      INPUT_PROJECT_SLUG: 'my-app',
      INPUT_ENVIRONMENT_KEY: 'production',
      INPUT_RESULTS_FILE: reportFile,
      INPUT_SUITE: 'e2e',
      INPUT_FAIL_ON_FAILED: 'true',
      INPUT_API_URL: baseUrl,
      INPUT_HTTP_MAX_ATTEMPTS: '2',
      GITHUB_OUTPUT: outputFile
    }, async () => {
      await assert.rejects(async () => { await run(); }, /contain failures/);
    });
  });

  fs.rmSync(reportFile, { force: true });
});
