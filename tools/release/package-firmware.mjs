#!/usr/bin/env node
/**
 * Packages built PlatformIO firmware binaries and generates `manifest.json`
 * for GitHub/Forgejo Releases and the WebFlasher tab.
 *
 * Usage:
 *   node tools/release/package-firmware.mjs --version v0.3 --out release-artifacts
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

const TARGETS = [
  {
    id: 'uno',
    pioEnv: 'uno',
    name: 'Arduino Uno + CNC Shield v3',
    mcu: 'atmega328p',
    protocol: 'stk500v1',
    baud: 115200,
    buildCandidates: ['firmware.hex'],
    outFile: 'eieiai-uno.hex',
  },
  {
    id: 'megapi',
    pioEnv: 'megapi',
    name: 'Makeblock MegaPi (ATmega2560)',
    mcu: 'atmega2560',
    protocol: 'stk500v2',
    baud: 115200,
    buildCandidates: ['firmware.hex'],
    outFile: 'eieiai-megapi.hex',
  },
  {
    id: 'esp32-d1-r32',
    pioEnv: 'esp32_d1_r32',
    name: 'Wemos D1 R32 (ESP32 + CNC Shield v3)',
    mcu: 'esp32',
    chip: 'esp32',
    bootOffset: '0x1000',
    protocol: 'esptool',
    baud: 460800,
    buildCandidates: ['firmware-merged.bin', 'firmware.bin'],
    outFile: 'eieiai-esp32-d1-r32.bin',
  },
  {
    id: 'mks-dlc32',
    pioEnv: 'mks_dlc32',
    name: 'MKS DLC32 (ESP32 + I2SO)',
    mcu: 'esp32',
    chip: 'esp32',
    bootOffset: '0x1000',
    protocol: 'esptool',
    baud: 460800,
    buildCandidates: ['firmware-merged.bin', 'firmware.bin'],
    outFile: 'eieiai-mks-dlc32.bin',
  },
  {
    id: 'mks-tinybee',
    pioEnv: 'mks_tinybee',
    name: 'MKS TinyBee (ESP32 + I2SO)',
    mcu: 'esp32',
    chip: 'esp32',
    bootOffset: '0x1000',
    protocol: 'esptool',
    baud: 460800,
    buildCandidates: ['firmware-merged.bin', 'firmware.bin'],
    outFile: 'eieiai-mks-tinybee.bin',
  },
  {
    id: 'esp32s3',
    pioEnv: 'esp32s3',
    name: 'ESP32-S3',
    mcu: 'esp32s3',
    chip: 'esp32s3',
    bootOffset: '0x0',
    protocol: 'esptool',
    baud: 921600,
    buildCandidates: ['firmware-merged.bin', 'firmware.bin'],
    outFile: 'eieiai-esp32s3.bin',
  },
  {
    id: 'skr-pico',
    pioEnv: 'skr_pico',
    name: 'BTT SKR Pico v1.0 (RP2040)',
    mcu: 'rp2040',
    protocol: 'uf2',
    baud: 115200,
    buildCandidates: ['firmware.uf2'],
    outFile: 'eieiai-skr-pico.uf2',
  },
];

function maybeMergeEsp32(envDir, target) {
  if (!target.chip) return;
  const mergedPath = resolve(envDir, 'firmware-merged.bin');
  const bootloader = resolve(envDir, 'bootloader.bin');
  const partitions = resolve(envDir, 'partitions.bin');
  const app = resolve(envDir, 'firmware.bin');
  if (!existsSync(bootloader) || !existsSync(partitions) || !existsSync(app)) return;

  const pioRoot = process.env.PLATFORMIO_CORE_DIR || resolve(homedir(), '.platformio');
  const esptoolPy = resolve(pioRoot, 'packages/tool-esptoolpy/esptool.py');
  const bootApp0 = resolve(pioRoot, 'packages/framework-arduinoespressif32/tools/partitions/boot_app0.bin');
  const pioPy = resolve(pioRoot, 'penv/bin/python');
  const pythonBin = existsSync(pioPy) ? pioPy : 'python3';
  if (!existsSync(esptoolPy) || !existsSync(bootApp0)) return;

  execFileSync(
    pythonBin,
    [
      esptoolPy,
      '--chip',
      target.chip,
      'merge-bin',
      '-o',
      mergedPath,
      target.bootOffset,
      bootloader,
      '0x8000',
      partitions,
      '0xe000',
      bootApp0,
      '0x10000',
      app,
    ],
    { stdio: 'inherit' },
  );
}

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
  const envDir = resolve(pioBuildRoot, target.pioEnv);
  maybeMergeEsp32(envDir, target);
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
