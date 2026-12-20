#!/usr/bin/env node
// Regenerate the QR codes of the install page (docs/ios/qr-*.svg).
//   cd ios/dist && npm i && node make-qr.mjs
// Each QR encodes exactly the URL listed in QR_CODES.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { LATEST_IPA_URL, SOURCE_URL } from './make-source.mjs';

export const QR_CODES = {
  'qr-source.svg': `sidestore://source?url=${SOURCE_URL}`,
  'qr-altstore.svg': `altstore://source?url=${SOURCE_URL}`,
  'qr-install.svg': `sidestore://install?url=${LATEST_IPA_URL}`,
};

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'ios');

for (const [file, text] of Object.entries(QR_CODES)) {
  const svg = await QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 4 });
  writeFileSync(join(outDir, file), svg);
  console.log(`${file}  ${text}`);
}
