#!/usr/bin/env node
/**
 * The end-of-turn check ("batch" mode) reports to the agent that edited the files, once per list:
 *   - the main agent's Stop reports only the files the main agent edited, not a subagent's
 *   - a subagent's SubagentStop (agent_id in the hook input) reports only that subagent's files
 *   - a subagent that edits in another worktree of the repo than its cwd still gets its report
 *   - the same unchanged list is reported once: the next stop, even in a new turn, is not blocked;
 *     a changed list is reported again; a clean list clears only that agent's files
 * Builds a small app in a temp git repo with a second worktree (foam3 is a link to a real
 * foam3 checkout, only read), then runs check.js --hook and --stop as Claude Code would.
 *
 *   node test/stop-per-agent.js <foam3 folder>
 *
 * Writes only in the temp folder. Exit 0: every check passed. Exit 1: a check failed.
 */
const { spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');

const [foamArg] = process.argv.slice(2);
if ( ! foamArg || ! fs.existsSync(path.join(foamArg, 'src', 'foam_node.js')) ) {
  console.error('usage: node test/stop-per-agent.js <foam3 folder>'); process.exit(2);
}
const check = path.join(__dirname, '..', 'scripts', 'check.js');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ftypechecks-stop-per-agent-')));
const app = path.join(tmp, 'app'), bench = path.join(tmp, 'bench');
const write = (root, f, text) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); };
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
// A class whose properties in `bad` have no class (a style problem: the Stop hook blocks).
const model = (name, props, bad) => `foam.CLASS({ package: 'com.t', name: '${name}', properties: [ ${
  props.map(p => bad.includes(p) ? `{ name: '${p}' }` : `{ class: 'String', name: '${p}' }`).join(', ')} ] });\n`;

fs.mkdirSync(app);
write(app, 'pom.js', "foam.POM({ name: 't', excludes: ['*'], projects: [ { name: 'foam3/pom' }, { name: 'src/com/t/pom' } ] });\n");
write(app, 'src/com/t/pom.js', "foam.POM({ name: 't', files: [ { name: 'A', flags: 'js' }, { name: 'B', flags: 'js' }, { name: 'C', flags: 'js' } ] });\n");
write(app, 'foam-check.config.json', JSON.stringify({ package: 'com.t', sources: ['src/com/t'], tsc: false, journals: false, hook: 'batch' }));
write(app, '.gitignore', 'foam3\n.foam-check\n');
write(app, 'src/com/t/A.js', model('A', ['a1'], ['a1']));
write(app, 'src/com/t/B.js', model('B', ['b1'], ['b1']));
write(app, 'src/com/t/C.js', model('C', ['c1'], []));
git(app, 'init', '-q', '-b', 'main');
git(app, 'add', '.');
git(app, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'start');
git(app, 'worktree', 'add', '-q', '-b', 'bench', bench);
for ( const root of [app, bench] ) fs.symlinkSync(path.resolve(foamArg), path.join(root, 'foam3'));

const env = { ...process.env, FTYPECHECKS_NO_LSP: '1', NO_COLOR: '1' };
const hookRun = (args, input) => {
  const r = spawnSync(process.execPath, [check, ...args], { cwd: input.cwd, encoding: 'utf8', input: JSON.stringify(input), env });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
};
// An Edit by the main agent (no agent_id) or by a subagent (agent_id, agent_type).
const edit = (file, agent, cwd = app) => hookRun(['--hook'], { session_id: 's1', cwd, hook_event_name: 'PostToolUse', tool_name: 'Edit',
  tool_input: { file_path: file }, ...(agent ? { agent_id: agent, agent_type: 'general-purpose' } : {}) });
const stopMain = (more = {}) => hookRun(['--stop'], { session_id: 's1', cwd: app, hook_event_name: 'Stop', stop_hook_active: false, ...more });
const stopSub = (agent, cwd = app) => hookRun(['--stop'], { session_id: 's1', cwd, hook_event_name: 'SubagentStop', stop_hook_active: false,
  agent_id: agent, agent_type: 'general-purpose', agent_transcript_path: '/nowhere.jsonl' });
const A = path.join(app, 'src/com/t/A.js'), B = path.join(app, 'src/com/t/B.js'), benchC = path.join(bench, 'src/com/t/C.js');

let failed = 0;
const expect = (what, ok, extra) => { console.log(`${ok ? 'pass' : 'FAIL'}: ${what}`); if ( ! ok ) { failed++; if ( extra ) console.log('  ' + String(extra).split('\n').join('\n  ')); } };

// The plugin runs this check at both ends: the main agent's Stop and each subagent's SubagentStop.
const hooks = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'hooks', 'hooks.json'), 'utf8')).hooks;
const runsStop = event => (hooks[event] || []).some(m => m.hooks.some(h => h.args && h.args.join(' ').endsWith('scripts/check.js --stop')));
expect('hooks.json runs check.js --stop on Stop and on SubagentStop', runsStop('Stop') && runsStop('SubagentStop'), JSON.stringify(Object.keys(hooks)));

// The main agent edits A; a subagent edits B in the same folder.
edit(A); edit(B, 'sub1');
let r = stopMain();
expect('main Stop: blocked for its own file A', r.status === 2 && /A\.js/.test(r.out), r.out);
expect('main Stop: not the subagent\'s file B', ! /B\.js/.test(r.out), r.out);
expect('main Stop: counts only its own file', /You edited 1 file this turn/.test(r.out), r.out);
r = stopSub('sub1');
expect('SubagentStop: blocked for its own file B', r.status === 2 && /B\.js/.test(r.out), r.out);
expect('SubagentStop: not the main agent\'s file A', ! /A\.js/.test(r.out), r.out);

// One report per unchanged list.
r = stopMain();
expect('same list, next turn: not blocked again', r.status === 0, r.out);
write(app, 'src/com/t/A.js', model('A', ['a1', 'a2'], ['a1', 'a2'])); edit(A);
r = stopMain();
expect('changed list: reported again', r.status === 2 && /a2/.test(r.out), r.out);
r = stopMain({ stop_hook_active: true });
expect('changed list, the stop right after: not blocked again', r.status === 0, r.out);
write(app, 'src/com/t/A.js', model('A', ['a1', 'a2'], [])); edit(A);
r = stopMain();
expect('main fixed its file: not blocked', r.status === 0, r.out);
write(app, 'src/com/t/A.js', model('A', ['a1'], ['a1']));
r = stopMain();
expect('a clean stop clears the main agent\'s list: a later change to A, not edited this turn, is not reported', r.status === 0, r.out);

// The subagent's list is its own: the main agent's clean stop did not clear it.
write(app, 'src/com/t/B.js', model('B', ['b1', 'b2'], ['b1', 'b2']));
r = stopSub('sub1');
expect('subagent list kept after the main agent\'s clean stop: its changed list is reported', r.status === 2 && /b2/.test(r.out), r.out);

// A subagent edits in the bench worktree while its cwd is the main checkout.
write(bench, 'src/com/t/C.js', model('C', ['c1'], ['c1'])); edit(benchC, 'sub2');
r = stopSub('sub2');
expect('subagent in another worktree: blocked for its file in that worktree', r.status === 2 && /C\.js/.test(r.out), r.out);
r = stopMain();
expect('main Stop: nothing of the bench subagent', r.status === 0, r.out);

if ( ! process.env.KEEP ) fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `stop-per-agent: ${failed} failed` : 'stop-per-agent: all passed');
process.exit(failed ? 1 : 0);
