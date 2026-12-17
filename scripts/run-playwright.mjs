import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const PORT = 3000;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const extraArgs = process.argv.slice(2);

async function isServerReady() {
  try {
    const res = await fetch(BASE_URL, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForServer(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isServerReady()) return true;
    await delay(250);
  }
  return false;
}

function killProcessTree(pid) {
  if (!pid) return Promise.resolve();
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
      });
      killer.on('close', () => resolve());
      killer.on('error', () => resolve());
    });
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Already exited
    }
  }
  return Promise.resolve();
}

async function main() {
  let serverProc = null;
  const alreadyRunning = await isServerReady();

  if (!alreadyRunning) {
    serverProc = spawn(
      process.execPath,
      ['./node_modules/vite/bin/vite.js', `--port=${PORT}`, '--host=127.0.0.1'],
      {
        stdio: 'ignore',
        detached: process.platform !== 'win32',
      }
    );

    const ready = await waitForServer(30000);
    if (!ready) {
      await killProcessTree(serverProc.pid);
      console.error(`Timed out waiting for Vite server on ${BASE_URL}`);
      process.exit(1);
    }
  }

  let exitCode = 1;
  try {
    exitCode = await new Promise((resolve) => {
      const pw = spawn(
        process.execPath,
        ['./node_modules/@playwright/test/cli.js', 'test', ...extraArgs],
        {
          stdio: 'inherit',
          env: {
            ...process.env,
            PW_EXTERNAL_SERVER: '1',
          },
        }
      );
      pw.on('close', (code) => resolve(code ?? 1));
      pw.on('error', () => resolve(1));
    });
  } finally {
    if (serverProc?.pid) {
      await killProcessTree(serverProc.pid);
    }
  }

  process.exit(exitCode);
}

main();
