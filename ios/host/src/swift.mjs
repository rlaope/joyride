import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {access, mkdir, readFile, rename, rm} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

export async function compileSwift(name) {
  if (process.platform !== 'darwin') throw Error('This feature requires macOS and Xcode tools.');
  const src = fileURLToPath(new URL(name + '.swift', import.meta.url));
  const dir = join(homedir(), 'Library/Caches/OGDive');
  const hash = createHash('sha256').update(await readFile(src)).digest('hex').slice(0, 16);
  const bin = join(dir, name + '-' + process.arch + '-' + hash);
  await mkdir(dir, {recursive:true, mode:0o700});
  try { await access(bin); return bin; } catch {}
  const tmp = bin + '.' + process.pid;
  try {
    await promisify(execFile)('xcrun', ['swiftc', '-swift-version', '5', src, '-o', tmp], {timeout:120000});
    await rename(tmp, bin);
    return bin;
  } finally {
    await rm(tmp, {force:true});
  }
}
