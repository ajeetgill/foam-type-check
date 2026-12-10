#!/usr/bin/env node
/**
 * TypeScript is found with no CLAUDE_PLUGIN_DATA (a check run by hand through Bash, in a bench
 * worktree or a subagent: Claude Code sets that variable for hooks only):
 *   - an installed plugin (<plugins>/cache/<marketplace>/<plugin>/<version>/scripts) finds the
 *     TypeScript in its data folder, <plugins>/data/<plugin>-<marketplace>
 *   - a run from a clone of this repository finds it in the plugin's data folder under ~/.claude
 *   - with no TypeScript at all, the install hint names that data folder
 * Builds a fake ~/.claude in a temp folder; its tsc is a small script that leaves a mark.
 *
 *   node test/tsc-path.js <foam3 folder>
 *
 * Writes only in the temp folder. Exit 0: every check passed. Exit 1: a check failed.
 */
const { spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');

const [foamArg] = process.argv.slice(2);
if ( ! foamArg || ! fs.existsSync(path.join(foamArg, 'src', 'foam_node.js')) ) {
  console.error('usage: node test/tsc-path.js <foam3 folder>'); process.exit(2);
}
const repo = path.join(__dirname, '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ftypechecks-tsc-path-')));
const home = path.join(tmp, 'home'), app = path.join(tmp, 'app'), mark = path.join(tmp, 'tsc-ran');
const write = (f, text, mode) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); if ( mode ) fs.chmodSync(f, mode); };

// The app: one clean class, no node_modules (like a bench).
fs.mkdirSync(app, { recursive: true });
fs.symlinkSync(path.resolve(foamArg), path.join(app, 'foam3'));
write(path.join(app, 'pom.js'), "foam.POM({ name: 't', excludes: ['*'], projects: [ { name: 'foam3/pom' }, { name: 'src/com/t/pom' } ] });\n");
write(path.join(app, 'src/com/t/pom.js'), "foam.POM({ name: 't', files: [ { name: 'A', flags: 'js' } ] });\n");
write(path.join(app, 'src/com/t/A.js'), "foam.CLASS({ package: 'com.t', name: 'A', properties: [ { class: 'String', name: 'a' } ] });\n");
write(path.join(app, 'foam-check.config.json'), JSON.stringify({ package: 'com.t', sources: ['src/com/t'], journals: false }));

// An installed copy of the plugin, the way Claude Code lays it out, and its data folder with a tsc.
const plugins = path.join(home, '.claude', 'plugins');
const installed = path.join(plugins, 'cache', 'mk', 'foam-type-check', '9.9.9');
fs.cpSync(path.join(repo, 'scripts'), path.join(installed, 'scripts'), { recursive: true });
fs.cpSync(path.join(repo, '.claude-plugin'), path.join(installed, '.claude-plugin'), { recursive: true });
const data = path.join(plugins, 'data', 'foam-type-check-mk');
const tsc = path.join(data, 'node_modules', '.bin', 'tsc');
write(tsc, `#!/bin/sh\necho ran > "${mark}"\nexit 0\n`, 0o755);

const env = { ...process.env, HOME: home, FTYPECHECKS_NO_LSP: '1', NO_COLOR: '1' };
delete env.CLAUDE_PLUGIN_DATA; delete env.CLAUDE_CONFIG_DIR; delete env.TSC;
const run = check => {
  try { fs.unlinkSync(mark); } catch (e) {}
  const r = spawnSync(process.execPath, [check, app], { cwd: app, encoding: 'utf8', env });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || ''), ran: fs.existsSync(mark) };
};

let failed = 0;
const expect = (what, ok, extra) => { console.log(`${ok ? 'pass' : 'FAIL'}: ${what}`); if ( ! ok ) { failed++; if ( extra ) console.log('  ' + String(extra).split('\n').join('\n  ')); } };

let r = run(path.join(installed, 'scripts', 'check.js'));
expect('installed plugin, no CLAUDE_PLUGIN_DATA: finds the tsc in its data folder', r.status === 0 && r.ran, r.out);

r = run(path.join(repo, 'scripts', 'check.js'));
expect('clone of the repository, no CLAUDE_PLUGIN_DATA: finds the tsc in the plugin data folder', r.status === 0 && r.ran, r.out);

fs.rmSync(path.join(data, 'node_modules'), { recursive: true });
r = run(path.join(installed, 'scripts', 'check.js'));
expect('no TypeScript: the install hint names the data folder', r.status === 1 && r.out.includes(`npm install --prefix "${data}" typescript`), r.out);

if ( ! process.env.KEEP ) fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `tsc-path: ${failed} failed` : 'tsc-path: all passed');
process.exit(failed ? 1 : 0);
