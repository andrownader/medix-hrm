import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore' });
  } else {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        /* already gone */
      }
    }
  }
}

async function waitForHealth(base, timeoutMs = 60000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`wrangler dev did not become healthy at ${base}`);
}

/** Whether a server could start on the port. One that has stopped answering may still hold it. */
function canListen(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen({ port, host: '127.0.0.1', exclusive: true }, () => probe.close(() => resolve(true)));
  });
}

async function waitForPortFree(port, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await canListen(port)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`port ${port} is still busy`);
}

/** Start `wrangler dev` on a fresh persist folder. */
export async function startCloud({ port, vars = {} } = {}) {
  const persist = fs.mkdtempSync(path.join(os.tmpdir(), 'medix-wrangler-'));
  const secret = vars.SESSION_SECRET || `cloud-test-session-secret-${port}-value`;
  await waitForPortFree(port);
  const args = [
    'wrangler',
    'dev',
    '--port',
    String(port),
    '--ip',
    '127.0.0.1',
    '--persist-to',
    persist,
    '--var',
    `SESSION_SECRET:${secret}`,
  ];
  for (const [key, value] of Object.entries(vars)) {
    if (key === 'SESSION_SECRET') continue;
    args.push('--var', `${key}:${value}`);
  }

  const wranglerBin = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const child = spawn(process.execPath, [wranglerBin, ...args.slice(1)], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: (() => {
      const childEnv = { ...process.env, ...vars, SESSION_SECRET: secret };
      if (!Object.prototype.hasOwnProperty.call(vars, 'IMPORT_KEY')) delete childEnv.IMPORT_KEY;
      return childEnv;
    })(),
    detached: process.platform !== 'win32',
  });

  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });

  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(base);
  } catch (error) {
    killTree(child.pid);
    throw new Error(`${error.message}\n${output.slice(-2000)}`);
  }

  return {
    base,
    async stop() {
      killTree(child.pid);
      await waitForPortFree(port);
      try {
        fs.rmSync(persist, { recursive: true, force: true });
      } catch {
        /* Windows may still hold the folder */
      }
    },
  };
}
