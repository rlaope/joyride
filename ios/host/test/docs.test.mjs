// The documented commands must be the ones that pass: the live tests share one
// WDA session and one MJPEG reader on the simulator, so they run one file at a time.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('item 8: npm run test:live runs the live suite serially and the README documents it', () => {
  const {scripts} = JSON.parse(read('../package.json'));
  assert.equal(scripts['test:live'], 'JOYRIDE_IOS_LIVE=1 node --test --test-concurrency=1 test/*.test.mjs');
  const readme = read('../../README.md');
  assert.match(readme, /npm run test:live/);
  // No documented live command may run the files in parallel.
  for (const line of readme.split('\n').filter(l => l.includes('JOYRIDE_IOS_LIVE=1') && l.includes('*.test.mjs')))
    assert.match(line, /--test-concurrency=1/, line);
});
