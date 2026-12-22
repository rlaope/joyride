#!/usr/bin/env node
// One Skydive task on an iPhone, simulator or the local Mac.
//   ogdive-ios [--sim UDID | --udid UDID] [--wda http://127.0.0.1:8100] --task "..."
//   ogdive-ios login
// Exit code: 0 finished, 2 Skydive access denied or an empty --sim/--udid, 1 anything else.
import {execFile, spawn} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {AuthError, loadCredentials, login} from './auth.mjs';
import {WdaDevice} from './device.mjs';
import {runSession} from './peer.mjs';
import {dictate} from './voice.mjs';
import {openPreview} from './preview.mjs';
import {MacDevice} from './mac.mjs';

const USAGE = `usage: ogdive-ios [--sim UDID | --udid UDID] [--wda URL] [--mjpeg URL] [--preview] (--task "..." | --voice)
       ogdive-ios --mac (--task "..." | --voice)
       ogdive-ios login`;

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

// A running WDA runner in `launchctl list`: a numeric PID, then the runner's
// own UIKitApplication label (SideStore may append a team suffix).
const RUNNER = /^\d+\t\S+\tUIKitApplication:com\.facebook\.WebDriverAgentRunner\.xctrunner(\.[A-Za-z0-9-]+)?(\[|$)/m;
// devicectl tunnelState values for a phone that can be reached now.
// CoreDevice's TunnelState is {unavailable, disconnected, connecting, connected}.
const REACHABLE = new Set(['connected', 'connecting', 'disconnected']);

function xcrun(args) {
  return new Promise((resolve, reject) => execFile('xcrun', args, {timeout:15000, maxBuffer:16 << 20},
    (error, stdout) => error ? reject(error) : resolve(stdout)));
}

// WDA's /status names no device. /wda/device/info gives the device name and
// isSimulator (its uuid is a vendor id, not the UDID). Drive only a device
// proven to be the one asked for: returns null when the WDA at `wda` can only
// be running on the target, otherwise the reason to refuse.
export async function checkTarget({sim, udid, wda, fetch, exec = xcrun}) {
  if (!sim && !udid) return null;
  let info;
  try {
    const response = await fetch(new URL('/wda/device/info', wda), {signal:AbortSignal.timeout(3000)});
    if (response.ok) info = (await response.json())?.value;
  } catch {}
  if (typeof info?.isSimulator !== 'boolean') return `WebDriverAgent at ${wda} did not say which device it runs on`;
  if (sim) {
    if (!info.isSimulator) return `WebDriverAgent at ${wda} runs on a real iPhone (${info.name}), not simulator ${sim}`;
    let booted;
    try {
      booted = Object.values(JSON.parse(await exec(['simctl', 'list', 'devices', 'booted', '-j'])).devices ?? {})
        .flat().filter(d => d.state === 'Booted');
    } catch { return 'Could not list simulators with xcrun simctl'; }
    const target = booted.find(d => d.udid === sim);
    if (!target) return `Simulator ${sim} is not booted`;
    if (target.name !== info.name)
      return `WebDriverAgent at ${wda} runs on "${info.name}", not on simulator ${sim} ("${target.name}")`;
    // Booted simulators can share a name; the WDA must then be the only
    // runner among them, and it must run on the one asked for.
    const runs = async udid => RUNNER.test(await exec(['simctl', 'spawn', udid, 'launchctl', 'list']));
    try {
      if (!await runs(sim)) return `WebDriverAgent at ${wda} is not running on simulator ${sim}`;
      for (const other of booted.filter(d => d.udid !== sim && d.name === info.name))
        if (await runs(other.udid))
          return `Simulator ${other.udid} ("${other.name}") also runs WebDriverAgent, so the one at ${wda} cannot be told apart.`
            + ' Shut the other simulator down or stop its runner';
    } catch { return `Could not tell which simulator runs WebDriverAgent at ${wda}`; }
    return null;
  }
  if (info.isSimulator) return `WebDriverAgent at ${wda} runs on a simulator (${info.name}), not on iPhone ${udid}`;
  let phones;
  try {
    phones = (JSON.parse(await exec(['devicectl', 'list', 'devices', '--json-output', '-'])).result?.devices ?? [])
      .filter(d => d.hardwareProperties?.reality !== 'simulated');
  } catch { return 'Could not list iPhones with xcrun devicectl'; }
  const device = phones.find(d => d.hardwareProperties?.udid === udid);
  // A paired iPhone that is not around is listed as unavailable. The target
  // must be reachable (a known non-unavailable state); any other phone counts
  // unless it is known to be away.
  const others = phones.filter(d => d !== device && d.connectionProperties?.tunnelState !== 'unavailable');
  if (!device || !REACHABLE.has(device.connectionProperties?.tunnelState))
    return `iPhone ${udid} is not connected to this Mac`;
  // iOS reports a generic name ("iPhone") to apps without the entitlement.
  const name = device.deviceProperties?.name;
  if (name && info.name && info.name !== info.model && info.name !== name)
    return `WebDriverAgent at ${wda} runs on "${info.name}", not on iPhone ${udid} ("${name}")`;
  // WDA's uuid is a vendor id, so nothing it reports maps to a UDID: with
  // another iPhone connected, the WDA could be running on that one.
  if (others.length)
    return `${others.length + 1} iPhones are connected and WebDriverAgent at ${wda} does not say which one it runs on.`
      + ` Connect only iPhone ${udid}`;
  return null;
}

export async function main(argv, {
  run = runSession, credentials = loadCredentials, signIn = login, fetch = globalThis.fetch, exec,
  out = line => console.log(line), err = line => console.error(line), signals = process,
  preview = openPreview, listen = dictate, makeMac = options => new MacDevice(options),
  makeDevice = options => new WdaDevice(options), exit = code => process.exit(code), forceMs = 2000,
} = {}) {
  let args;
  try {
    args = parseArgs({args:argv, allowPositionals:true, options:{
      voice:{type:'boolean'}, preview:{type:'boolean'}, mac:{type:'boolean'},
      task:{type:'string'}, wda:{type:'string'}, mjpeg:{type:'string'},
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
  if (positionals.length || (values.voice ? values.task !== undefined : !values.task?.trim())
    || (values.mac && [values.sim, values.udid, values.wda, values.mjpeg].some(v => v !== undefined))
    || (values.sim !== undefined && values.udid !== undefined)) {
    err(USAGE);
    return 1;
  }
  // An empty target would silently skip the device check.
  if (values.sim === '' || values.udid === '') {
    err(`--${values.sim === '' ? 'sim' : 'udid'} needs a UDID`);
    err(USAGE);
    return 2;
  }

  if (!values.mac) {
    values.wda ??= 'http://127.0.0.1:8100';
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
    const wrong = await checkTarget({sim:values.sim, udid:values.udid, wda:values.wda, fetch, exec});
    if (wrong) {
      err(`${wrong}. Refusing to drive another device.`);
      err(`Start WebDriverAgent for it with: ios/wda/run.sh ${target}   (stop the other runner first)`);
      return 1;
    }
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
  const onStop = reason => {
    if (abort.signal.aborted) return;
    err(reason);
    abort.abort();
  };
  const device = values.mac ? makeMac({onStop}) : makeDevice({baseUrl:values.wda});
  const video = values.mac ? {mac:true} : {mjpegUrl:values.mjpeg ?? mjpegFor(values.wda)};
  let monitor;
  let interrupts = 0;
  // A second Ctrl-C forces the exit, but first gives WDA up to forceMs to
  // answer a pending POST /session and DELETE it, so no session is left behind.
  const forceStop = async () => {
    if (values.mac) { device.abort(); exit(130); return; }
    err('Force stop: closing the WDA session first...');
    const closing = (async () => {
      await device.creating?.catch(() => {});
      return device.close();
    })().catch(() => false);
    const closed = await Promise.race([closing, new Promise(r => setTimeout(() => r(false), forceMs).unref?.())]);
    if (!closed) err('Warning: the WDA session may still be open; the next ogdive-ios run replaces it');
    exit(130);
  };
  const onInterrupt = () => {
    if (++interrupts > 1) {
      if (interrupts === 2) forceStop();
      else exit(130);  // a third Ctrl-C: leave now, even if WDA is wedged
      return;
    }
    err('Stopping...');
    abort.abort();
  };
  signals.on('SIGINT', onInterrupt);
  signals.on('SIGTERM', onInterrupt);
  try {
    const status = line => { err(line); monitor?.status(line); };
    if (values.mac || values.preview || values.voice) {
      monitor = await preview({mac:!!values.mac, mjpegUrl:video.mjpegUrl, signal:abort.signal, onStop});
      device.onPointer = (x, y, press) => monitor.pointer(x / device.size.width, y / device.size.height, press);
    }
    const task = values.voice ? await listen({
      signal:abort.signal, onState:status, onPartial:text => monitor.transcript(text),
    }) : values.task;
    if (!task?.trim() || abort.signal.aborted) return 1;
    if (values.voice || values.mac) {
      if (!await monitor.confirm(task) || abort.signal.aborted) return 1;
      // The user can spend any amount of time reviewing a transcript.
      if (!values.mac) {
        const wrong = await checkTarget({sim:values.sim, udid:values.udid, wda:values.wda, fetch, exec});
        if (wrong) { err(wrong + '. Refusing to drive another device.'); return 1; }
      }
    }
    if (abort.signal.aborted) return 1;
    monitor?.transcript(task);
    monitor?.start();
    err(`Task: ${task}`);
    const outcome = await run({
      task, device, video, credentials:source, abort:abort.signal, log:status,
    });
    if (outcome.ok) {
      out('Skydive finished.');
      return 0;
    }
    out(`Skydive ended: ${outcome.reason}${outcome.detail ? ` [${outcome.detail}]` : ''}`);
    return outcome.accessDenied ? 2 : 1;
  } catch (error) {
    if (!abort.signal.aborted) err(error.message);
    return 1;
  } finally {
    monitor?.close();
    signals.off('SIGINT', onInterrupt);
    signals.off('SIGTERM', onInterrupt);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // werift can keep sockets referenced after close; teardown has finished here.
  main(process.argv.slice(2)).then(code => process.exit(code), () => process.exit(1));
}
