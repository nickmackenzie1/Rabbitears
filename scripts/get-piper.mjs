// Downloads Piper (text-to-speech) and the announcer voice into /opt/piper at
// image build time. Never fails the build: without it the announcer just shows text.
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const DIR = '/opt';
const PIPER = 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_x86_64.tar.gz';
const VOICE = process.env.PIPER_VOICE || 'en/en_US/ryan/high/en_US-ryan-high';
const HF = `https://huggingface.co/rhasspy/piper-voices/resolve/main/${VOICE}`;

async function download(url, file) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  await fs.writeFile(file, Buffer.from(await res.arrayBuffer()));
}

try {
  if (process.arch !== 'x64') throw new Error(`no Piper build wired up for ${process.arch}`);
  await download(PIPER, '/tmp/piper.tgz');
  execFileSync('tar', ['-xzf', '/tmp/piper.tgz', '-C', DIR]);
  await download(`${HF}.onnx`, `${DIR}/piper/voice.onnx`);
  await download(`${HF}.onnx.json`, `${DIR}/piper/voice.onnx.json`);
  execFileSync(`${DIR}/piper/piper`, ['--help'], { stdio: 'ignore' });
  console.log('piper: ready');
} catch (err) {
  console.warn(`piper: skipped (${err.message}); the announcer will show text only`);
}
