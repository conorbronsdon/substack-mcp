import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { assertExpectedTools } from './expected-tools.mjs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const scratch = mkdtempSync(join(tmpdir(), 'substack-package-'));
// npm supplies its JS entrypoint: avoid platform-dependent shell/bin quoting.
assert.ok(process.env.npm_execpath, 'Run through npm run test:package');
const npm = (args, cwd) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
  cwd, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'],
  // npm 11 forwards this global setting into lifecycle environments, then
  // rejects it in a project install. Scripts remain disabled explicitly.
  env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'npm_config_allow_scripts')),
});
const requiredFiles = ['package.json', 'server.json', 'README.md', 'LICENSE', 'CHANGELOG.md',
  'docs/calendar-sync.md', 'docs/cloud-calendar-sync.md', 'docs/subscribers.md', 'docs/subscriber-step-up.md', 'docs/subscriber-export.md', 'docs/subscriber-export-design.md', 'docs/authoring.md', 'docs/export.md', 'docs/analytics-rankings.md', 'docs/audience.md', 'docs/analytics-to-draft.md', 'docs/editorial.md', 'docs/remote-images.md', 'docs/draft-changes.md',
  'docs/workflow.md', 'docs/tool-contract.md', 'docs/draft-tags.md', 'docs/plugins.md', 'docs/containers.md',
  'docs/compatibility.md', 'docs/compatibility-report.md', 'docs/release-checklist.md', 'docs/distribution.md', 'docs/typescript-api.md', 'docs/reader-sessions.md', 'docs/reader-research.md', 'docs/community-writes.md', 'docs/operator-cli.md', 'docs/http-transport.md', 'docs/publication-memory.md', 'docs/agent-feedback.md', 'docs/errors.md', 'dist/index.js', 'dist/login.js'];
let transport;
try {
  const [packed] = JSON.parse(npm(['pack', '--json', '--ignore-scripts', '--pack-destination', scratch], process.cwd()));
  const paths = new Set(packed.files.map(file => file.path));
  assert.ok(!paths.has('scripts/expected-tools.mjs'), 'Tool catalog must stay out of the npm package');
  for (const path of requiredFiles) assert.ok(paths.has(path), `Missing package file: ${path}`);
  for (const { path } of packed.files) {
    assert.ok(path.startsWith('dist/') || requiredFiles.includes(path), `Unexpected package file: ${path}`);
    assert.ok(!path.includes('__tests__') && !path.endsWith('.map'), `Development artifact: ${path}`);
  }
  npm(['install', '--prefix', scratch, '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', join(scratch, packed.filename)], scratch);
  const installed = join(scratch, 'node_modules', ...pkg.name.split('/'));
  const installedPkg = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  assert.equal(installedPkg.version, pkg.version);
  for (const bin of Object.values(installedPkg.bin)) assert.ok(existsSync(resolve(installed, bin)), `Missing bin: ${bin}`);
  const help = execFileSync(process.execPath, [resolve(installed, installedPkg.bin['substack-mcp-login']), '--help'], { encoding: 'utf8', timeout: 10_000 });
  assert.match(help, /Usage: substack-mcp-login/);
  assert.match(help, /--verify-identity/);

  const requireInstalled = createRequire(join(installed, 'package.json'));
  const { Client } = await import(pathToFileURL(requireInstalled.resolve('@modelcontextprotocol/sdk/client/index.js')).href);
  const { StdioClientTransport } = await import(pathToFileURL(requireInstalled.resolve('@modelcontextprotocol/sdk/client/stdio.js')).href);
  // A deliberately tiny environment excludes actual credentials and multi-publication config.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) =>
    /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP)$/i.test(key) && value !== undefined));
  const testSessionToken = `example-${randomUUID()}`;
  const readerSessionToken = `example-${randomUUID()}`;
  Object.assign(env, {
    SUBSTACK_MCP_HOME: join(scratch, 'empty-session'),
    SUBSTACK_PUBLICATION_URL: 'http://127.0.0.1:1',
    SUBSTACK_USER_ID: '0', SUBSTACK_SESSION_TOKEN: testSessionToken,
    SUBSTACK_REQUEST_TIMEOUT_MS: '100', MCP_TRANSPORT: 'stdio',
  });
  const cli = resolve(installed, installedPkg.bin['substack-mcp']);
  assert.match(execFileSync(process.execPath, [cli, '--help'], { env, encoding: 'utf8', timeout: 10_000 }), /Usage: substack-mcp/);
  assert.match(execFileSync(process.execPath, [cli, 'export', '--help'], { env, encoding: 'utf8', timeout: 10_000 }), /source\.json/);
  // A mistyped access level must stop startup, not fall back to full access.
  assert.throws(() => execFileSync(process.execPath, [cli], { env: { ...env, SUBSTACK_ACCESS: 'readonly' }, encoding: 'utf8', timeout: 10_000, stdio: 'pipe' }),
    error => error.status === 1 && /SUBSTACK_ACCESS must be one of/.test(error.stderr));
  assert.throws(() => execFileSync(process.execPath, [cli, 'export', '-1'], { env, encoding: 'utf8', timeout: 10_000, stdio: 'pipe' }), error => error.status === 2);
  const localPost = join(scratch, 'local post.md');
  writeFileSync(localPost, 'Private opening.\n\n[TODO]');
  const checkArgs = [cli, 'drafts', 'check', localPost];
  const checkOpts = { env: { SUBSTACK_MCP_HOME: env.SUBSTACK_MCP_HOME }, encoding: 'utf8', timeout: 10_000, stdio: 'pipe' };
  const review = JSON.parse(execFileSync(process.execPath, checkArgs, checkOpts));
  assert.equal(review.findings[0].code, 'editorial_placeholder');
  assert.equal(review.write_attempts, 0);
  assert.ok(!JSON.stringify(review).includes('Private opening'));
  assert.throws(() => execFileSync(process.execPath, [...checkArgs, '--strict'], checkOpts),
    error => error.status === 1 && JSON.parse(error.stdout).ok === false);
  assert.match(execFileSync(process.execPath, [cli, 'drafts', '--help'], { env, encoding: 'utf8', timeout: 10_000 }), /drafts apply/);
  assert.throws(() => execFileSync(process.execPath, [cli, 'drafts', 'apply'], { env, encoding: 'utf8', timeout: 10_000, stdio: 'pipe' }), error => error.status === 2);
  assert.match(execFileSync(process.execPath, [cli, 'login', '--help'], { env, encoding: 'utf8', timeout: 10_000 }), /--profile/);
  assert.match(execFileSync(process.execPath, [cli, 'profiles', '--help'], { env, encoding: 'utf8', timeout: 10_000 }), /SUBSTACK_PROFILES/);
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, [cli, 'profiles', 'list'], { env, encoding: 'utf8', timeout: 10_000 })).profiles, []);
  assert.throws(() => execFileSync(process.execPath, [cli, 'status', '--json'], { env: { ...env, SUBSTACK_PROFILES: 'missing' }, encoding: 'utf8', timeout: 10_000, stdio: 'pipe' }), error => error.status === 1);
  // Preview must work from the installed package with no publication configured.
  const notePath = join(scratch, 'offline note.md');
  writeFileSync(notePath, '**Offline** [example](https://example.invalid/note)');
  const previewArgs = [cli, 'notes', 'preview', notePath, '--url', 'https://example.invalid/card'];
  const offline = { env: { SUBSTACK_MCP_HOME: env.SUBSTACK_MCP_HOME }, encoding: 'utf8', timeout: 10_000 };
  const noteResult = JSON.parse(execFileSync(process.execPath, previewArgs, offline));
  assert.equal(noteResult.command, 'notes preview');
  assert.equal(noteResult.write_attempts, 0);
  assert.equal(noteResult.attachment_url, 'https://example.invalid/card');
  assert.equal(noteResult.body_json.content[0].content[0].text, 'Offline');
  const noteHtml = execFileSync(process.execPath, [...previewArgs, '--html'], offline);
  assert.match(noteHtml, /<strong>Offline<\/strong>/);
  assert.doesNotMatch(noteHtml, /<(?:a|img|script)\b/i);
  const doctorEnv = { ...env, SUBSTACK_PUBLICATION_URL: 'https://example.invalid', SUBSTACK_USER_ID: '1' };
  assert.match(execFileSync(process.execPath, [cli, 'compatibility', '--help'], { env, encoding: 'utf8', timeout: 10_000 }), /Offline by default/);
  const report = JSON.parse(execFileSync(process.execPath, [cli, 'compatibility', 'report'], { env: doctorEnv, encoding: 'utf8', timeout: 10_000 }));
  assert.equal(report.ok, true);
  assert.equal(report.code, 'offline_report');
  assert.equal(report.protocol.initialize, 'pass');
  assert.equal(report.protocol.tools_list, 'pass');
  assert.equal(report.authentication.status, 'not_checked');
  assert.ok(!JSON.stringify(report).includes(testSessionToken));
  assert.ok(!JSON.stringify(report).includes('example.invalid'));
  assert.throws(() => execFileSync(process.execPath, [cli, 'compatibility', 'report', '--unknown'], { env: doctorEnv, encoding: 'utf8', timeout: 10_000, stdio: 'pipe' }), error => error.status === 2);
  const diagnosis = JSON.parse(execFileSync(process.execPath, [cli, 'doctor', '--json'], { env: doctorEnv, encoding: 'utf8', timeout: 10_000 }));
  const status = JSON.parse(execFileSync(process.execPath, [cli, 'status', '--json'], { env: doctorEnv, encoding: 'utf8', timeout: 10_000 }));
  assert.equal(status.version, pkg.version);
  assert.equal(status.mode, 'configuration_only');
  assert.equal(status.publications[0].authentication, 'not_checked');
  assert.ok(!JSON.stringify(status).includes(testSessionToken));
  assert.match(execFileSync(process.execPath, [cli, 'drafts', 'export', '--help'], { env, encoding: 'utf8', timeout: 10_000 }), /source\.json/);
  for (const args of [['drafts', 'list', '--help'], ['analytics', '--help'], ['subscribers', '--help']]) {
    assert.match(execFileSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', timeout: 10_000 }), /Read-only JSON/);
  }
  assert.throws(() => execFileSync(process.execPath, [cli, 'drafts', 'get', '-1'], { env, encoding: 'utf8', timeout: 10_000, stdio: 'pipe' }), error => error.status === 2);
  for (const args of [['drafts', 'create', '--help'], ['posts', 'search', '--help'], ['drafts', 'preflight', '--help']]) {
    assert.match(execFileSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', timeout: 10_000 }), /drafts create <markdown-file>/);
  }
  assert.match(execFileSync(process.execPath, [cli, 'images', 'upload', '--help'], { env, encoding: 'utf8', timeout: 10_000 }), /images upload <image-file>/);
  assert.throws(() => execFileSync(process.execPath, [cli, 'images', 'upload'], { env, encoding: 'utf8', timeout: 10_000, stdio: 'pipe' }), error => error.status === 2);
  const unsupportedMarkdown = join(scratch, 'unsupported.md');
  writeFileSync(unsupportedMarkdown, ['| A | B |', '|---|---|', '| x | y |'].join(String.fromCharCode(10)));
  assert.throws(() => execFileSync(process.execPath, [cli, 'drafts', 'create', unsupportedMarkdown, '--title', 'T'], { env: doctorEnv, encoding: 'utf8', timeout: 10_000, stdio: 'pipe' }),
    error => error.status === 1 && JSON.parse(error.stderr).code === 'unsupported_markdown' && JSON.parse(error.stderr).command === 'drafts create');
  for (const args of [['posts', 'search', 'hello', '--publication', 'missing'], ['drafts', 'preflight', '42', '--publication', 'missing'], ['drafts', 'create', unsupportedMarkdown, '--title', 'T', '--publication', 'missing']]) {
    assert.throws(() => execFileSync(process.execPath, [cli, ...args], { env: doctorEnv, encoding: 'utf8', timeout: 10_000, stdio: 'pipe' }), error => {
      const result = JSON.parse(error.stderr);
      return error.status === 2 && result.code === 'publication_required' && result.command === args.slice(0, 2).join(' ');
    });
  }
  for (const args of [['drafts', 'create', join(scratch, 'missing.md'), '--title', 'T'], ['posts', 'search', 'hello', '--limit', '51'], ['drafts', 'preflight', '0'], ['drafts', 'plan']]) {
    assert.throws(() => execFileSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', timeout: 10_000, stdio: 'pipe' }), error => error.status === 2);
  }
  assert.equal(diagnosis.ok, true);
  assert.equal(diagnosis.mode, 'configuration_only');
  assert.equal(diagnosis.publications[0].authentication, 'not_checked');
  assert.ok(!JSON.stringify(diagnosis).includes(testSessionToken), 'Doctor must not print session tokens');
  for (const [args, commandEnv, status] of [
    [['doctor', '--json'], env, 1],
    [['doctor', '--unknown'], doctorEnv, 2],
    [['unknown'], doctorEnv, 2],
  ]) {
    assert.throws(() => execFileSync(process.execPath, [cli, ...args], { env: commandEnv, encoding: 'utf8', timeout: 10_000, stdio: 'pipe' }), error => error.status === status);
  }
  for (const overrides of [
    { SUBSTACK_PUBLICATION_URL: '', SUBSTACK_SESSION_TOKEN: '', SUBSTACK_USER_ID: '' },
    { SUBSTACK_PUBLICATION_URL: 'https://example.invalid/path' },
    { SUBSTACK_USER_ID: '1partial' },
    { SUBSTACK_SESSION_TOKEN: `${testSessionToken}; other=value` },
    { SUBSTACK_PUB_A_PUBLICATION_URL: 'https://example.invalid', SUBSTACK_PUB_A_SESSION_TOKEN: testSessionToken, SUBSTACK_PUB_A_USER_ID: '1',
      SUBSTACK_PUB_B_PUBLICATION_URL: 'https://example.invalid', SUBSTACK_PUB_B_SESSION_TOKEN: testSessionToken, SUBSTACK_PUB_B_USER_ID: '0' },
  ]) {
    assert.throws(() => execFileSync(process.execPath, [cli, 'serve'], { env: { ...doctorEnv, ...overrides }, encoding: 'utf8', timeout: 10_000, stdio: 'pipe' }), error => {
      assert.equal(error.status, 1);
      assert.match(error.stderr, /Invalid (publication URL|SUBSTACK_USER_ID|session token)/);
      assert.ok(!error.stderr.includes(testSessionToken), 'Startup must not print session tokens');
      assert.ok(!error.stderr.includes('server running'), 'Invalid configuration must fail before connection');
      assert.ok(error.stderr.includes('substack-mcp doctor --json'), 'Startup must explain the diagnostic command');
      assert.ok(!/\n\s+at /.test(error.stderr), 'Configuration failures should not dump a stack');
      if (overrides.SUBSTACK_PUB_B_USER_ID) assert.match(error.stderr, /publication "b"/);
      return true;
    });
  }
  for (const mode of ["stdio", "http"]) for (const overrides of [
    { SUBSTACK_READER_SESSION_TOKEN: readerSessionToken },
    { SUBSTACK_READER_USER_ID: '7' },
    { SUBSTACK_READER_SESSION_TOKEN: '', SUBSTACK_READER_USER_ID: '7' },
    { SUBSTACK_READER_SESSION_TOKEN: `${readerSessionToken}; other=bad`, SUBSTACK_READER_USER_ID: '7' },
    { SUBSTACK_READER_SESSION_TOKEN: readerSessionToken, SUBSTACK_READER_USER_ID: 'not-an-id' },
  ]) {
    assert.throws(() => execFileSync(process.execPath, [cli, 'serve'], {
      env: { ...doctorEnv, ...overrides, MCP_TRANSPORT: mode }, encoding: 'utf8', timeout: 10_000, stdio: 'pipe',
    }), error => {
      assert.equal(error.status, 1);
      assert.match(error.stderr, /Both SUBSTACK_READER|Invalid session token|Invalid SUBSTACK_USER_ID/);
      assert.ok(!error.stderr.includes(readerSessionToken), 'Reader startup errors must not print credentials');
      assert.ok(!error.stderr.includes('server running'), 'Invalid reader config must fail before connection');
      return true;
    });
  }
  assert.throws(() => execFileSync(process.execPath, [cli, 'serve'], {
    env: { ...doctorEnv, SUBSTACK_READER_RESEARCH: '1' }, encoding: 'utf8', timeout: 10_000, stdio: 'pipe',
  }), error => {
    assert.equal(error.status, 1);
    assert.match(error.stderr, /SUBSTACK_READER_RESEARCH=1 requires SUBSTACK_READER_SESSION_TOKEN/);
    assert.ok(!error.stderr.includes('server running'), 'Reader research without a reader credential must fail before connection');
    return true;
  });
  transport = new StdioClientTransport({
    command: process.execPath, args: [cli], stderr: 'pipe',
    env: { ...doctorEnv, SUBSTACK_READER_RESEARCH: '1', SUBSTACK_READER_SESSION_TOKEN: readerSessionToken, SUBSTACK_READER_USER_ID: '7' },
  });
  const readerTools = new Client({ name: 'reader-research-smoke', version: '1.0.0' });
  await readerTools.connect(transport, { timeout: 10_000 });
  const readerNames = ['get_reader_notes_feed', 'get_reader_post', 'list_reader_inbox', 'list_reader_subscriptions'];
  const listedReader = (await readerTools.listTools()).tools.filter(t => readerNames.includes(t.name));
  assert.deepEqual(listedReader.map(t => t.name).sort(), readerNames);
  for (const tool of listedReader) {
    assert.ok(tool.outputSchema);
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.ok(!Object.hasOwn(tool.inputSchema.properties, 'publication'));
  }
  await readerTools.close();
  transport = new StdioClientTransport({
    command: process.execPath, args: [cli], stderr: 'pipe',
    env: { ...doctorEnv, SUBSTACK_ARCHIVE: '1', SUBSTACK_HISTORY: '1' },
  });
  const memory = new Client({ name: 'memory-smoke', version: '1.0.0' });
  await memory.connect(transport, { timeout: 10_000 });
  const optional = (await memory.listTools()).tools.filter(t => ["compare_publication_history", "get_post_history", "search_local_archive", "sync_publication"].includes(t.name));
  assert.deepEqual(optional.map(t => t.name).sort(), ['compare_publication_history', 'get_post_history', 'search_local_archive', 'sync_publication']);
  for (const tool of optional) {
    assert.ok(tool.outputSchema);
    assert.equal(tool.annotations.readOnlyHint, tool.name !== 'sync_publication');
    assert.ok(!Object.hasOwn(tool.inputSchema.properties, 'publication'));
  }
  const empty = await memory.callTool({ name: 'search_local_archive', arguments: { query: 'example' } });
  assert.equal(empty.structuredContent.coverage.posts, 0);
  assert.equal(empty.structuredContent.total_matches, 0);
  const comparison = await memory.callTool({ name: 'compare_publication_history', arguments: {
    start: '2026-01-01T00:00:00Z', end: '2026-01-02T00:00:00Z',
  } });
  assert.equal(comparison.structuredContent.total_change, null);
  assert.ok(!existsSync(join(doctorEnv.SUBSTACK_MCP_HOME, 'memory')));
  await memory.close();
  // Startup validates the same config as doctor. Its background auth read may
  // attempt the reserved .invalid host, bounded by the synthetic 100ms deadline.
  transport = new StdioClientTransport({ command: process.execPath, args: [resolve(installed, installedPkg.bin['substack-mcp'])], env: doctorEnv, stderr: 'pipe' });
  const client = new Client({ name: 'package-smoke', version: '1.0.0' });
  await client.connect(transport, { timeout: 10_000 });
  assert.equal(client.getServerVersion()?.version, pkg.version, 'MCP handshake version must match npm');
  const { tools } = await client.listTools({}, { timeout: 10_000 });
  assertExpectedTools(tools);
  assert.equal(tools.filter(tool => tool.outputSchema).length, 36, "Object tools must advertise output schemas");
  for (const tool of tools) assert.equal(typeof tool.annotations?.readOnlyHint, 'boolean', `Missing annotation: ${tool.name}`);
  for (const [name, arguments_] of [
    ['create_post_comment', { account_user_id: 1, post_id: 42, body: 'Example comment' }],
    ['restack', { account_user_id: 1, target_type: 'note', target_id: 84 }],
  ]) {
    const preview = await client.callTool({ name, arguments: arguments_ });
    assert.notEqual(preview.isError, true);
    assert.equal(preview.structuredContent.status, 'dry_run');
    assert.equal(preview.structuredContent.write_attempts, 0);
    const blocked = await client.callTool({ name, arguments: { ...arguments_, dry_run: false, confirm_publish: true } });
    assert.equal(blocked.structuredContent.code, 'community_writes_disabled');
    assert.equal(blocked.structuredContent.write_attempts, 0);
  }
  assert.equal((await client.listPrompts()).prompts.length, 4);
  await client.close();
  // SUBSTACK_ACCESS must reach the running server on both transports, not only createServer().
  const { StreamableHTTPClientTransport } = await import(pathToFileURL(requireInstalled.resolve('@modelcontextprotocol/sdk/client/streamableHttp.js')).href);
  const drafting = ['create_draft', 'update_draft', 'update_draft_tags', 'upload_image'];
  const reads = tools.filter(tool => tool.annotations.readOnlyHint).map(tool => tool.name);
  for (const [level, expected] of [['read', reads], ['drafts', [...reads, ...drafting]]]) {
    const check = async (label, over) => {
      const limited = new Client({ name: 'access-smoke', version: '1.0.0' });
      try {
        await limited.connect(over, { timeout: 10_000 });
        assert.deepEqual((await limited.listTools({}, { timeout: 10_000 })).tools.map(tool => tool.name).sort(), [...expected].sort(), `SUBSTACK_ACCESS=${level} over ${label}`);
        const note = await limited.callTool({ name: 'create_note', arguments: { body: 'Example' } }).catch(() => ({ isError: true }));
        assert.equal(note.isError, true, `create_note at ${level} over ${label}`);
      } finally { await limited.close(); }
    };
    const levelEnv = { ...doctorEnv, SUBSTACK_ACCESS: level };
    transport = new StdioClientTransport({ command: process.execPath, args: [cli], env: levelEnv, stderr: 'pipe' });
    await check('stdio', transport);
    const port = await new Promise((done, fail) => {
      const probe = createServer().once('error', fail).listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); });
    });
    const http = spawn(process.execPath, [cli], { stdio: 'ignore',
      env: { ...levelEnv, MCP_TRANSPORT: 'http', MCP_HTTP_HOST: '127.0.0.1', MCP_HTTP_PORT: String(port) } });
    try {
      const until = Date.now() + 10_000;
      while (!await fetch(`http://127.0.0.1:${port}/health`).then(r => r.ok, () => false)) {
        assert.ok(Date.now() < until && http.exitCode === null, 'HTTP server did not start');
        await new Promise(done => setTimeout(done, 50));
      }
      await check('HTTP', new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    } finally {
      if (http.exitCode === null) { const exited = new Promise(done => http.once('exit', done)); http.kill(); await exited; }
    }
  }
  const profile = join(scratch, 'voice.newsletter.md');
  writeFileSync(profile, '# Voice profile: Example');
  const voiceConfig = JSON.parse(execFileSync(process.execPath, [cli, 'voice', 'config', profile],
    { env, encoding: 'utf8', timeout: 10_000 }));
  assert.deepEqual(voiceConfig, { env: { SUBSTACK_VOICE_PROFILE: profile } });
  const registerConfig = JSON.parse(execFileSync(process.execPath,
    [cli, 'voice', 'config', '--register', 'newsletter', scratch], { env, encoding: 'utf8', timeout: 10_000 }));
  assert.deepEqual(registerConfig, voiceConfig);
  transport = new StdioClientTransport({
    command: process.execPath, args: [cli], stderr: 'pipe',
    env: { ...doctorEnv, ...voiceConfig.env, SUBSTACK_MANAGING_EDITOR: '1' },
  });
  const editorial = new Client({ name: 'editorial-smoke', version: '1.0.0' });
  await editorial.connect(transport, { timeout: 10_000 });
  assertExpectedTools((await editorial.listTools()).tools);
  assert.ok((await editorial.listPrompts()).prompts.some(p => p.name === 'managing_editor'));
  const calendar = await editorial.getPrompt({ name: 'managing_editor', arguments: { workflow: 'calendar', evidence: 'supplied' } });
  assert.equal(calendar.messages.length, 1);
  assert.match(calendar.messages[0].content.text, /weekly hours/);
  assert.doesNotMatch(JSON.stringify(calendar), /Voice profile: Example/);
  const voice = await editorial.getPrompt({ name: 'write_in_my_voice', arguments: { task: 'Suggest a headline' } });
  assert.equal(voice.messages[1].content.resource.text, '# Voice profile: Example');
  await editorial.close();
  // Opt-in agent feedback, end to end through the installed binary (#235).
  const feedbackHome = join(scratch, 'feedback-home');
  transport = new StdioClientTransport({
    command: process.execPath, args: [cli], stderr: 'pipe',
    env: { ...doctorEnv, SUBSTACK_MCP_HOME: feedbackHome, SUBSTACK_AGENT_FEEDBACK: '1' },
  });
  const feedback = new Client({ name: 'feedback-smoke', version: '1.0.0' });
  await feedback.connect(transport, { timeout: 10_000 });
  const feedbackTools = (await feedback.listTools()).tools;
  assert.equal(feedbackTools.length, tools.length + 1);
  assert.ok(feedbackTools.some(t => t.name === 'send_feedback'));
  for (const tool of feedbackTools.filter(t => t.name !== 'send_feedback')) assert.ok(Object.hasOwn(tool.inputSchema.properties ?? {}, 'intent'), tool.name);
  const intended = await feedback.callTool({ name: 'create_post_comment', arguments: { account_user_id: 1, post_id: 42, body: 'Example comment', intent: 'package smoke' } });
  assert.equal(intended.structuredContent.status, 'dry_run');
  const filed = await feedback.callTool({ name: 'send_feedback', arguments: { message: 'Example <tool> report from the package smoke test.' } });
  assert.deepEqual(filed.structuredContent, { recorded: true });
  await feedback.close();
  const feedbackEnv = { env: { SUBSTACK_MCP_HOME: feedbackHome }, encoding: 'utf8', timeout: 10_000 };
  assert.match(execFileSync(process.execPath, [cli, 'feedback', 'list'], feedbackEnv), /package smoke test/);
  assert.match(execFileSync(process.execPath, [cli, 'feedback', 'list', '--calls'], feedbackEnv), /"intent":"package smoke"/);
  console.log(`Installed ${pkg.name}@${pkg.version}: ${packed.files.length} files, both bins load, handshake version agrees, all ${tools.length} tools present.`);
} finally {
  await transport?.close();
  // Only remove the unique directory created above, never a caller-supplied path.
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
