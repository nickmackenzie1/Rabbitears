// The station announcer's voice: Piper text-to-speech, run locally on the CPU.
// The Docker image ships Piper and a voice; elsewhere set PIPER_BIN / PIPER_MODEL.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';

const BIN = process.env.PIPER_BIN || '/opt/piper/piper';
const MODEL = process.env.PIPER_MODEL || '/opt/piper/voice.onnx';

export const voiceAvailable = () => existsSync(BIN) && existsSync(MODEL);

let queue = Promise.resolve(); // one synthesis at a time, so the box stays snappy

export function speak(text, dir) {
  const id = crypto.createHash('sha1').update(`${MODEL}|${text}`).digest('hex').slice(0, 16);
  const file = path.join(dir, `${id}.wav`);
  const job = queue.then(async () => {
    if (existsSync(file)) return { id, file };
    await fs.mkdir(dir, { recursive: true });
    await new Promise((resolve, reject) => {
      const p = spawn(BIN, ['--model', MODEL, '--output_file', file, '--length_scale', '1.05'], { stdio: ['pipe', 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', (d) => (err += d).slice(-2000));
      p.on('error', reject);
      p.on('close', (code) => (code === 0 && existsSync(file) ? resolve() : reject(new Error(`piper exited ${code}: ${err.slice(-300)}`))));
      p.stdin.end(text.replace(/\s+/g, ' ').trim() + '\n');
    });
    return { id, file };
  });
  queue = job.catch(() => {});
  return job;
}
