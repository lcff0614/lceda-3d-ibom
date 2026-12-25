import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const bridgeDir = path.resolve(__dirname, '../bridge-eext');

const extJson = JSON.parse(fs.readFileSync(path.join(bridgeDir, 'extension.json'), 'utf8'));
const outName = `${extJson.name}_v${extJson.version}.eext`;
const outPath = path.join(bridgeDir, outName);

const filesToInclude = [
  'extension.json',
  'dist/index.js',
  'images/logo.png',
];

const zip = new JSZip();
for (const rel of filesToInclude) {
  const full = path.join(bridgeDir, rel);
  zip.file(rel, fs.readFileSync(full));
}

const buf = await zip.generateAsync({
  type: 'nodebuffer',
  compression: 'DEFLATE',
  compressionOptions: { level: 9 },
});

fs.writeFileSync(outPath, buf);
console.log(`Built ${outPath} (${buf.length} bytes)`);
