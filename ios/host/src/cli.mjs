#!/usr/bin/env node
// joyride-ios: drive an iPhone (or simulator) running WebDriverAgent with one
// typed Skydive session from this Mac.
//   joyride-ios [--sim UDID | --udid UDID] [--wda http://127.0.0.1:8100] --task "..."
//   joyride-ios login
// Exit code: 0 finished, 2 Skydive access denied, 1 anything else.
import {spawn} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {AuthError, loadCredentials, login} from './auth.mjs';
import {WdaDevice} from './device.mjs';
import {runSession} from './peer.mjs';

const USAGE = `usage: joyride-ios [--sim UDID | --udid UDID] [--wda URL] [--mjpeg URL] --task "..."
       joyride-ios login`;

function openUrl(url) {
  spawn('open', [url], {stdio:'ignore', detached:true}).unref();
}

// Same host as WDA; WDA's MJPEG server listens on 9100 (iproxy forwards both).
function mjpegFor(wda) {
  const url = new URL(wda);
  url.port = '9100';
  url.pathname = '/';
  return url.href.replace(/\/$/, '');
}

export async function main(argv, {
  run = runSession, credentials = loadCredentials, signIn = login, fetch = globalThis.fetch,
  out = line => console.log(line), err = line => console.error(line), signals = process,
} = {}) {
  let args;
  try {
    args = parseArgs({args:argv, allowPositionals:true, options:{
      task:{type:'string'}, wda:{type:'string', default:'http://127.0.0.1:8100'}, mjpeg:{type:'string'},
      sim:{type:'string'}, udid:{type:'string'}, help:{type:'boolean', short:'h'},
    }});
  } catch (error) {
    err(error.message);
    err(USAGE);
    return 1;
  }
  const {values, positionals} = args;
  if (values.help) { out(USAGE); return 0; }

  if (positionals[0] === 'login') {
    try {
      await signIn({openUrl});
      out('Signed in. Credentials are in ~/.joyride-ios/auth.json');
      return 0;
    } catch (error) {
      err(`Sign-in failed: ${error instanceof AuthError ? error.message : 'unexpected error'}`);
      return 1;
    }
  }
  if (positionals.length || typeof values.task !== 'string' || !values.task.trim() || (values.sim && values.udid)) {
    err(USAGE);
    return 1;
  }

  const target = values.sim ? `--sim ${values.sim}` : values.udid ? `--udid ${values.udid} --team TEAMID` : '--sim UDID';
  try {
    const response = await fetch(new URL('/status', values.wda), {signal:AbortSignal.timeout(3000)});
    const status = await response.json();
    if (!response.ok || status?.value?.ready === false) throw Error();
  } catch {
    err(`WebDriverAgent is not answering at ${values.wda}.`);
    err(`Start it with: ios/wda/run.sh ${target}   (build it first with ios/wda/build.sh)`);
    return 1;
  }

  let creds;
  try { creds = await credentials(); }
  catch (error) {
    err(error instanceof AuthError ? error.message : 'Could not read ChatGPT credentials');
    return 1;
  }
  // The first exchange uses what was just read; a 401 asks once for a refresh.
  const source = async ({refresh}) => refresh ? credentials({refresh:true}) : creds;

  const abort = new AbortController();
  let interrupts = 0;
  const onInterrupt = () => {
    if (++interrupts > 1) process.exit(130);
    err('Stopping...');
    abort.abort();
  };
  signals.on('SIGINT', onInterrupt);
  signals.on('SIGTERM', onInterrupt);
  try {
    err(`Task: ${values.task}`);
    const outcome = await run({
      task:values.task, device:new WdaDevice({baseUrl:values.wda}),
      video:{mjpegUrl:values.mjpeg ?? mjpegFor(values.wda)},
      credentials:source, abort:abort.signal, log:line => err(line),
    });
    if (outcome.ok) {
      out('Skydive finished.');
      return 0;
    }
    out(`Skydive ended: ${outcome.reason}${outcome.detail ? ` [${outcome.detail}]` : ''}`);
    return outcome.accessDenied ? 2 : 1;
  } finally {
    signals.off('SIGINT', onInterrupt);
    signals.off('SIGTERM', onInterrupt);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // werift can keep sockets referenced after close; teardown has finished here.
  main(process.argv.slice(2)).then(code => process.exit(code), () => process.exit(1));
}
