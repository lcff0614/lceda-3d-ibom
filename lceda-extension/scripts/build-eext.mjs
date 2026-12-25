import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const extDir = path.resolve(__dirname, '..');

const extJson = JSON.parse(fs.readFileSync(path.join(extDir, 'extension.json'), 'utf8'));
const releaseDir = path.join(extDir, 'release');
fs.mkdirSync(releaseDir, { recursive: true });

const outName = `${extJson.name}_v${extJson.version}.eext`;
const outPath = path.join(releaseDir, outName);

const filesToInclude = [
  { src: 'extension.json', dest: 'extension.json' },
  { src: 'src/index.js', dest: 'dist/index.js' },
  { src: 'iframe/index.html', dest: 'iframe/index.html' },
  { src: 'images/logo.png', dest: 'images/logo.png' },
];

const zip = new JSZip();
for (const entry of filesToInclude) {
  const full = path.join(extDir, entry.src);
  zip.file(entry.dest, fs.readFileSync(full));
}

const buf = await zip.generateAsync({
  type: 'nodebuffer',
  compression: 'DEFLATE',
  compressionOptions: { level: 9 },
});

fs.writeFileSync(outPath, buf);
console.log(`Built ${outPath} (${buf.length} bytes)`);
