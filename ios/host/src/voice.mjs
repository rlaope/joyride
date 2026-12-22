// One English command, transcribed locally. Neither the microphone nor the
// evolving transcript goes to Skydive. Only the caller can submit the result.
import { execFile, spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const RATE = 16000;
const FRAME = RATE * 2 / 50;  // 20 ms of mono signed 16-bit PCM
const NO_SPEECH = 'No speech detected. Check the microphone and try again.';

function wav(pcm) {
  // RIFF/WAVE, mono PCM, 16 kHz. Give Whisper a complete, seekable snapshot.
  const header = Buffer.from('524946460000000057415645666d74201000000001000100' +
    '803e0000007d0000020010006461746100000000', 'hex');
  header.writeUInt32LE(pcm.length + 36, 4);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function transcribe(whisper, model, pcm, signal, partial) {
  const args = ['-m', model, '-l', 'en', '-np', '-nt', '-f', '-', '-otxt', '-of', '-'];
  if (partial) args.push('-bs', '1', '-bo', '1', '-nf');
  const job = run(whisper, args, {signal, timeout:15000, killSignal:'SIGKILL'});
  // If the decoder exits early, its exit status explains the broken pipe.
  job.child.stdin.on('error', () => {});
  job.child.stdin.end(wav(pcm));
  const {stdout} = await job;
  return stdout.replace(/\s+/g, ' ').trim();
}

// Find a short utterance, allowing for background noise and brief pauses.
// Keep 300 ms of pre-roll so that soft leading consonants aren't clipped.
function capture(ffmpeg, mic, signal, onState, preview) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'avfoundation', '-i', ':' + mic,
      '-af', 'highpass=f=110', '-ar', String(RATE), '-ac', '1', '-f', 's16le', 'pipe:1',
    ], {stdio:['ignore', 'pipe', 'pipe']});
    const pcm = Buffer.alloc(20 * RATE * 2);
    let length = 0, pos = 0, start = -1, last = 0, voiced = 0, next = 0;
    let done = false, noise = 0, error = '';
    const kill = () => proc.kill('SIGKILL');
    const abort = () => finish(signal.reason);
    const timeout = setTimeout(() => finish(Error('Microphone timed out. Check macOS microphone access.')), 25000);
    function finish(reason) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      process.off('exit', kill);
      kill();
      if (reason) reject(reason);
      else resolve(pcm.subarray(start, pos));
    }
    process.once('exit', kill);
    signal?.addEventListener('abort', abort, {once:true});
    proc.once('error', () => finish(Error('Cannot start ffmpeg. Install a build with AVFoundation.')));
    proc.stderr.on('data', data => { error = (error + data).slice(-500); });
    proc.once('close', () => finish(Error('Microphone stopped. Check macOS microphone access. ' + error.trim())));
    proc.stdout.on('data', chunk => {
      if (done) return;
      length += chunk.copy(pcm, length);
      while (!done && pos + FRAME <= length) {
        let sum = 0;
        for (let i = pos; i < pos + FRAME; i += 2) sum += pcm.readInt16LE(i) ** 2;
        const level = Math.sqrt(sum / (FRAME / 2));
        pos += FRAME;
        // Measure the room before prompting the user.
        if (pos <= 10 * FRAME) {
          noise += level / 10;
          if (pos === 10 * FRAME) {
            try { onState('Listening…'); }
            catch (error) { return finish(error); }
          }
          continue;
        }
        if (level > Math.max(36, Math.min(600, noise * 2.8))) {
          if (start < 0) start = Math.max(0, pos - 15 * FRAME);
          last = pos;
          voiced++;
        }
        if (start >= 0 && pos - last >= 42 * FRAME) {
          if (voiced >= 9) return finish();
          start = -1;  // ignore a transient click
          voiced = 0;
        }
        if (voiced < 9 && pos >= 400 * FRAME) return finish(Error(NO_SPEECH));
        if (pos === pcm.length) return finish(Error('Voice command too long. Try a shorter request.'));
        if (voiced >= 9 && pos >= next && pos - start >= 50 * FRAME) {
          next = pos + 32 * FRAME;
          preview(pcm.subarray(start, pos));
        }
      }
    });
  });
}

export async function dictate({
  signal, onState = () => {}, onPartial,
  model = process.env.OGDIVE_WHISPER_MODEL ?? join(homedir(), '.cache/whisper-cpp/ggml-base.en.bin'),
  mic = process.env.OGDIVE_MIC ?? 'default', ffmpeg = 'ffmpeg', whisper = 'whisper-cli',
} = {}) {
  signal?.throwIfAborted();
  if (!/^(default|\d+)$/.test(mic)) throw Error('Set OGDIVE_MIC to an AVFoundation audio device index or default.');
  if (!(await stat(model).catch(() => null))?.isFile()) {
    throw Error('Missing Whisper model. Set OGDIVE_WHISPER_MODEL to a local ggml-base.en.bin file.');
  }
  try { await run(whisper, ['--version'], {signal, timeout:5000}); }
  catch {
    signal?.throwIfAborted();
    throw Error('Install whisper-cli with brew install whisper.cpp before using voice input.');
  }
  signal?.throwIfAborted();
  const previews = new AbortController();
  let busy = false;
  // Never queue stale hypotheses or deliver one after the final transcript.
  async function preview(pcm) {
    if (!onPartial || busy) return;
    busy = true;
    try {
      const text = await transcribe(whisper, model, pcm, previews.signal, true);
      if (text && !previews.signal.aborted) onPartial(text);
    } catch { /* Only the full transcription is required. */ }
    finally { busy = false; }
  }
  const pcm = await capture(ffmpeg, mic, signal, onState, preview).finally(() => previews.abort());
  signal?.throwIfAborted();
  onState('Transcribing…');
  const text = await transcribe(whisper, model, pcm, signal, false);
  signal?.throwIfAborted();
  if (!/[a-z]/i.test(text) || /^(?:\[.*\]|\(.*\))$/.test(text)) throw Error(NO_SPEECH);
  return text;
}
