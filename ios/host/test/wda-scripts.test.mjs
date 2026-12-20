// ios/wda/build.sh and run.sh argument parsing. Only bad arguments are
// tried, so neither script gets as far as git, xcodebuild or curl.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const script = name => fileURLToPath(new URL(`../../wda/${name}`, import.meta.url));

test('item 9: an option without its value prints usage and exits 2', () => {
  for (const name of ['build.sh', 'run.sh']) {
    for (const args of [['--sim'], ['--udid'], ['--udid', 'U', '--team'], ['--team', 'T', '--udid'], ['--bogus']]) {
      const r = spawnSync('bash', [script(name), ...args], {encoding:'utf8', timeout:10000});
      assert.equal(r.status, 2, `${name} ${args.join(' ')}: exit ${r.status}`);
      assert.match(r.stderr, /^usage: .*--sim UDID \| --udid UDID --team TEAMID/m, `${name} ${args.join(' ')}`);
    }
  }
});
