#!/usr/bin/env node
/**
 * Packages built PlatformIO firmware binaries and generates `manifest.json`
 * for GitHub/Forgejo Releases and the WebFlasher tab.
 *
 * Usage:
 *   node tools/release/package-firmware.mjs --version v0.1.0 --out release-artifacts
 */

import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';

const TARGETS = [
  {
    id: 'uno',
    name: 'Arduino Uno + CNC Shield v3',
    mcu: 'atmega328p',
    protocol: 'stk500v1',
    baud: 115200,
    buildCandidates: ['firmware.hex'],
    outFile: 'eieiai-uno.hex',
  },
  {
    id: 'megapi',
    name: 'Makeblock MegaPi (ATmega2560)',
    mcu: 'atmega2560',
    protocol: 'stk500v2',
    baud: 115200,
    buildCandidates: ['firmware.hex'],
    outFile: 'eieiai-megapi.hex',
  },
  {
    id: 'esp32s3',
    name: 'ESP32-S3',
    mcu: 'esp32s3',
    protocol: 'esptool',
    baud: 921600,
    buildCandidates: ['firmware-merged.bin', 'firmware.bin'],
    outFile: 'eieiai-esp32s3.bin',
  },
];

function parseArgs(argv) {
  let version = '0.0.0-dev';
  let outDirs = ['release-artifacts'];
  const customOut = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--version' && argv[i + 1]) {
      version = argv[++i].replace(/^v/, '');
    } else if (argv[i] === '--out' && argv[i + 1]) {
      customOut.push(argv[++i]);
    }
  }
  if (customOut.length > 0) outDirs = customOut;
  return { version, outDirs };
}

function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(readFileSync(filePath));
  return hash.digest('hex');
}

const { version, outDirs } = parseArgs(process.argv.slice(2));
const pioBuildRoot = resolve(process.cwd(), 'firmware/.pio/build');
const boards = [];

for (const outDir of outDirs) {
  mkdirSync(resolve(process.cwd(), outDir), { recursive: true });
}

for (const target of TARGETS) {
  const envDir = resolve(pioBuildRoot, target.id);
  const srcRel = target.buildCandidates.find((f) => existsSync(resolve(envDir, f)));
  if (!srcRel) {
    console.warn(`[package-firmware] skipping ${target.id}: no binary found in ${envDir}`);
    continue;
  }
  const srcPath = resolve(envDir, srcRel);
  const sha256 = sha256File(srcPath);
  const size = readFileSync(srcPath).byteLength;

  for (const outDir of outDirs) {
    copyFileSync(srcPath, resolve(process.cwd(), outDir, target.outFile));
  }

  boards.push({
    id: target.id,
    name: target.name,
    mcu: target.mcu,
    protocol: target.protocol,
    baud: target.baud,
    file: target.outFile,
    size,
    sha256,
  });
}

const manifest = {
  version,
  generatedAt: new Date().toISOString(),
  boards,
};

for (const outDir of outDirs) {
  writeFileSync(
    resolve(process.cwd(), outDir, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );
}

console.log(
  `[package-firmware] packaged ${boards.length} board(s) for v${version} -> ${outDirs.join(', ')}`,
);
