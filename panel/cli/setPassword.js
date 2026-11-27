import { randomBytes } from 'node:crypto';
import path from 'node:path';
import readline from 'node:readline';
import { createPanelRuntimeConfig } from '../config.js';
import { hashPassword } from '../middleware/auth.js';
import { createEnvService } from '../services/envService.js';

function parseCliArgs(argv) {
  let password = null;
  let useStdin = false;
  let envFile = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--stdin') {
      useStdin = true;
    } else if (arg === '--password' || arg === '-p') {
      if (i + 1 >= argv.length) {
        throw new Error(`Flag ${arg} membutuhkan nilai password.`);
      }
      password = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--password=')) {
      password = arg.slice('--password='.length);
    } else if (arg === '--target' || arg === '--file') {
      if (i + 1 >= argv.length) {
        throw new Error(`Flag ${arg} membutuhkan path file.`);
      }
      envFile = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--target=')) {
      envFile = arg.slice('--target='.length);
    } else if (arg.startsWith('--file=')) {
      envFile = arg.slice('--file='.length);
    } else if (arg === '--help' || arg === '-h') {
      return { help: true };
    } else {
      throw new Error(`Argumen tidak dikenal: ${arg}`);
    }
  }

  return { help: false, password, useStdin, envFile };
}

async function readPasswordFromStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

function promptHidden(questionText) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      rl.question(questionText, (answer) => {
        rl.close();
        resolve(answer);
      });
      return;
    }

    process.stdout.write(questionText);
    const stdin = process.stdin;
    const prevRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();

    let value = '';
    const onData = (buf) => {
      const str = buf.toString('utf8');
      for (const ch of str) {
        if (ch === '\u0003') {
          stdin.setRawMode(Boolean(prevRaw));
          stdin.pause();
          stdin.off('data', onData);
          process.stdout.write('\n');
          reject(new Error('Dibatalkan oleh pengguna.'));
          return;
        }
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(Boolean(prevRaw));
          stdin.pause();
          stdin.off('data', onData);
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
          }
          continue;
        }
        value += ch;
      }
    };

    stdin.on('data', onData);
  });
}

function validatePasswordInput(password) {
  if (typeof password !== 'string' || password.length < 10) {
    throw new Error('Password panel minimal harus 10 karakter.');
  }
  if (password.length > 256) {
    throw new Error('Password panel maksimal 256 karakter.');
  }
  if (/[\r\n\0]/.test(password)) {
    throw new Error('Password tidak boleh mengandung karakter baris baru atau null byte.');
  }
}

async function main() {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.help) {
    console.log('Penggunaan: npm run panel:password [-- --password <pass> | --stdin]');
    return;
  }

  let password = parsed.password;
  if (parsed.useStdin) {
    password = await readPasswordFromStdin();
  } else if (password === null) {
    const first = await promptHidden('Masukkan password baru untuk Aisyah Panel (min 10 karakter): ');
    validatePasswordInput(first);
    const second = await promptHidden('Ulangi password baru: ');
    if (first !== second) {
      throw new Error('Konfirmasi password tidak cocok.');
    }
    password = first;
  }

  validatePasswordInput(password);

  const runtimeConfig = createPanelRuntimeConfig(
    parsed.envFile ? { envFile: path.resolve(parsed.envFile) } : {}
  );
  const envService = createEnvService({ envFile: runtimeConfig.envFile });

  const { values } = await envService.readRawValues();
  const passwordHash = await hashPassword(password);
  const updates = {
    PANEL_PASSWORD_HASH: passwordHash,
  };

  let generatedSessionSecret = false;
  if (!String(values.get('PANEL_SESSION_SECRET') || '').trim()) {
    updates.PANEL_SESSION_SECRET = randomBytes(32).toString('hex');
    generatedSessionSecret = true;
  }

  await envService.setInternalKeys(updates);

  console.log('[Panel CLI] PANEL_PASSWORD_HASH berhasil diperbarui dengan aman (mode 0600).');
  if (generatedSessionSecret) {
    console.log('[Panel CLI] PANEL_SESSION_SECRET baru (32-byte hex) dibuat dan disimpan.');
  } else {
    console.log('[Panel CLI] PANEL_SESSION_SECRET yang sudah ada tetap dipertahankan.');
  }
  console.log('[Panel CLI] Restart proses aisyah-panel jika panel sedang berjalan.');
}

main().catch((err) => {
  console.error(`[Panel CLI Error] ${err?.message || err}`);
  process.exit(1);
});
