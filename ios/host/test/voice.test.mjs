import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dictate } from '../src/voice.mjs';

// Exercise actual child-process pipes, including uneven PCM chunk boundaries,
// without the Mac microphone or a model download.
function fixture(t, capture, transcript = '  Open settings.  ') {
  const dir = mkdtempSync(join(tmpdir(), 'ogdive-voice-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  function script(name, code) {
    const path = join(dir, name);
    writeFileSync(path, '#!/usr/bin/env node\n' + code, {mode:0o700});
    return path;
  }
  const ffmpeg = script('capture.cjs', `
    const args = process.argv.slice(2);
    if (args[args.indexOf('-i') + 1] !== ':3') process.exit(10);
    function frames(n, level) {
      const buf = Buffer.alloc(640 * n);
      for (let i = 0; i < buf.length; i += 2) buf.writeInt16LE(level, i);
      process.stdout.write(buf.subarray(0, 257));
      process.stdout.write(buf.subarray(257));
    }
    ${capture}
  `);
  const whisper = script('decoder.cjs', `
    if (process.argv.includes('--version')) process.exit(0);
    const buf = require('node:fs').readFileSync(0);
    if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.readUInt32LE(24) !== 16000 ||
        buf.readUInt32LE(40) !== buf.length - 44 || buf.length < 44 + 640 * 10) process.exit(11);
    console.log(process.argv.includes('-nf') ? 'Opening' : ${JSON.stringify(transcript)});
  `);
  return {ffmpeg, whisper, model:whisper, mic:'3'};
}

test('voice previews a partial, then returns only the final local transcript after silence', async t => {
  const options = fixture(t, `
    frames(10, 25);
    frames(60, 800);
    const wait = setInterval(() => {
      if (!require('node:fs').existsSync(__filename + '.ready')) return;
      clearInterval(wait);
      frames(45, 25);
    }, 10);
  `);
  const events = [];
  const text = await dictate({...options, onState:s => events.push(s), onPartial:s => {
    events.push(s);
    writeFileSync(options.ffmpeg + '.ready', '');
  }});
  assert.equal(text, 'Open settings.');
  assert.deepEqual(events, ['Listening…', 'Opening', 'Transcribing…']);
});

test('silence and a single click do not submit a command', async t => {
  const options = fixture(t, 'frames(20, 30); frames(1, 1000); frames(400, 30);');
  await assert.rejects(dictate(options), /No speech/);
});

test('long, uninterrupted input is rejected rather than used as a partial instruction', async t => {
  const options = fixture(t, 'frames(10, 0); frames(1000, 500);');
  await assert.rejects(dictate(options), /too long/);
});

test('empty results and sound descriptions are not commands', async t => {
  for (const result of ['', '[BLANK_AUDIO]', '(background noise)']) {
    const options = fixture(t, 'frames(10, 0); frames(50, 600); frames(50, 0);', result);
    await assert.rejects(dictate(options), /No speech/);
  }
});

test('abort during capture closes the microphone and stops before transcription', async t => {
  const options = fixture(t, 'frames(10, 0); setInterval(() => {}, 5000);');
  const controller = new AbortController();
  const states = [];
  await assert.rejects(dictate({...options, signal:controller.signal, onState:s => {
    states.push(s);
    controller.abort();
  }}), {name:'AbortError'});
  assert.deepEqual(states, ['Listening…']);
});

test('missing or invalid setup fails without submitting anything', async t => {
  const options = fixture(t, 'process.exit(1)');
  await assert.rejects(dictate({...options, model:options.model + '.missing'}), /OGDIVE_WHISPER_MODEL/);
  await assert.rejects(dictate({...options, whisper:options.whisper + '.missing'}), /brew install whisper.cpp/);
  await assert.rejects(dictate({...options, mic:'1:2'}), /OGDIVE_MIC/);
  await assert.rejects(dictate(options), /microphone access/);
});
