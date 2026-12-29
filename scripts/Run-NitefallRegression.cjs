'use strict';
// Run only known safe, isolated fixtures. No production server or DB.
// Tests execute in separate Node processes with temporary app-data directories.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');

const project = path.resolve(__dirname, '..');
const isolated = [
  'test-matchmaking.cjs', 'test-chat.cjs', 'test-video.cjs',
  ...[
    'admin', 'analytics', 'auto-start', 'ban-ui', 'bans', 'behavior-load',
    'beta-operations', 'beta-provisioning', 'blocking', 'connections', 'database-cleanup', 'default-ip',
    'dependency-audit', 'environment', 'features', 'friday-card', 'friday-schedule-ui',
    'friday-schedule', 'gps-location', 'hosted-beta', 'lifecycle', 'load-testing',
    'location-validation-ui', 'location-validation', 'production-release', 'rate-limit-ui',
    'rate-limits', 'rematch-ui', 'rematch', 'report-ui', 'reporting',
    'security-hardening', 'sessions', 'stun-ui', 'system-health',
    'watchdog-launcher', 'watchdog'
  ].map(name => 'tests/' + name + '.cjs')
];
const liveOnly = new Set(['tests/security-live.cjs']);
const transport = [
  { name: 'Transport smoke: 10 clients', args: ['--users', '10'] },
  { name: 'Transport smoke: excessive clicks', args: ['--behavior', 'click-limits', '--clients', '10'] },
  { name: 'Transport smoke: reconnects', args: ['--behavior', 'disconnect', '--clients', '10'] }
];
const keepEnv = new Set(['PATH', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'LANG', 'LC_ALL', 'TZ']);
function environment(dir) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => keepEnv.has(k.toUpperCase())));
  return {...env, HOME:dir, USERPROFILE:dir, LOCALAPPDATA:dir, APPDATA:dir,
    XDG_DATA_HOME:dir, XDG_CONFIG_HOME:dir, TMP:dir, TEMP:dir, TMPDIR:dir, NODE_ENV:'test'};
}
function checkInventory() {
  const rootTests = fs.readdirSync(project).filter(x => /^test-.*\.cjs$/.test(x));
  const tests = fs.readdirSync(path.join(project, 'tests')).filter(x => x.endsWith('.cjs')).map(x => 'tests/' + x);
  const known = new Set([...isolated, ...liveOnly]);
  const unknown = [...rootTests, ...tests].filter(x => !known.has(x));
  if (unknown.length) throw Error('Classify new tests in Run-NitefallRegression.cjs before CI: ' + unknown.join(', '));
  for (const file of isolated) if (!fs.existsSync(path.join(project, file))) throw Error('Missing regression test: ' + file);
}
function run(name, args, timeout = 60000) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nitefall-regression-'));
  const started = performance.now();
  let result;
  try {
    result = spawnSync(process.execPath, args, {
      cwd: project, env: environment(dir), encoding: 'utf8',
      timeout, maxBuffer: 4 * 1024 * 1024, windowsHide:true
    });
  } finally {
    fs.rmSync(dir, {recursive:true, force:true, maxRetries:3, retryDelay:200});
  }
  const elapsed = ((performance.now()-started)/1000).toFixed(2);
  const ok = !result.error && result.status === 0;
  console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + ' | ' + elapsed + 's');
  if (ok) {
    const lines = (result.stdout || '').split(/\r?\n/).filter(s => s.startsWith('PASS:'));
    for (const line of lines) console.log('  ' + line);
  } else {
    if (result.error) console.error(result.error.message);
    console.error((result.stdout || '').slice(-16000));
    console.error((result.stderr || '').slice(-16000));
    if (result.signal) console.error('Terminated by ' + result.signal);
  }
  return {name, ok, elapsed};
}
function main() {
  const argv = process.argv.slice(2);
  if (argv.length > 1 || (argv.length && !['--transport','--transport-only'].includes(argv[0]))) {
    throw Error('Usage: node scripts/Run-NitefallRegression.cjs [--transport | --transport-only]');
  }
  checkInventory();
  const tests = argv[0] === '--transport-only' ? [] : isolated.map(name => ({name, args:[name]}));
  if (argv.length) {
    // Missing dependencies must fail, never silently skip network tests.
    require.resolve('socket.io', {paths:[project]});
    for (const t of transport) tests.push({name:t.name,args:['scripts/Run-NitefallLoadTest.cjs',...t.args]});
  }
  const results = tests.map(t => run(t.name,t.args));
  const passed = results.filter(t=>t.ok).length;
  console.log('\n' + passed + '/' + results.length + ' checks passed.');
  // This is GitHub's own job summary; never include fixture payloads or env values.
  if (process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_STEP_SUMMARY) {
    const summary = ['## Nitefall regression tests', '', '**' + passed + '/' + results.length + ' checks passed**', '',
      '| Check | Result | Duration |','| --- | --- | --- |',
      ...results.map(t=>'| '+t.name+' | '+(t.ok?'PASS':'FAIL')+' | '+t.elapsed+' s |'), '',
      'Tests use isolated fixtures and loopback transport; no production sessions, database writes or real video. Backup retention is a separate workflow step.', ''].join('\n');
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
  if (passed !== results.length) process.exitCode = 1;
}
try {main()} catch(error) {console.error(error.message);process.exitCode=1}
