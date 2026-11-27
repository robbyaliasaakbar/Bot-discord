import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { withFileLock } from '../src/utils/fileLock.js';
import { createJsonStore } from '../src/utils/jsonStore.js';
import { createMemoryStore } from '../src/utils/memory.js';

function runNodeChild(moduleUrl, envVars) {
  return new Promise((resolve, reject) => {
    const childScript = `
      import { createMemoryStore } from ${JSON.stringify(moduleUrl)};
      const mdPath = process.env.TEST_MD_PATH;
      const jsonPath = process.env.TEST_JSON_PATH;
      const workerId = process.env.TEST_WORKER_ID;
      const count = Number(process.env.TEST_COUNT || '10');
      const targetUserId = process.env.TEST_USER_ID;

      const store = createMemoryStore({ mdPath, jsonPath, maxEntries: 200 });

      const profileRes = await store.saveMemberProfile({
        userId: targetUserId,
        callingUser: 'Worker_' + workerId,
        gender: 'Laki laki',
        characterUserId: 'Karakter dari worker ' + workerId,
        invokerId: '111111111111111111',
        invokerRole: 'super_admin',
      });
      if (!profileRes.ok) {
        throw new Error('saveMemberProfile failed: ' + profileRes.error);
      }

      for (let i = 0; i < count; i++) {
        const saved = await store.saveMemory({
          guildId: '900000000000000001',
          category: 'fact',
          content: 'Item_' + workerId + '_' + i,
          invokerId: '111111111111111111',
          invokerName: workerId,
          invokerRole: 'super_admin',
        });
        if (!saved.ok) {
          throw new Error('saveMemory failed: ' + saved.error);
        }
        await store.listMemories({ guildId: '900000000000000001' });
      }
    `;

    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', childScript],
      {
        env: { ...process.env, ...envVars },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    let stderr = '';
    let stdout = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Child worker exited with code ${code}: ${stderr || stdout}`));
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

test('withFileLock menserialisasikan task dan selalu membersihkan .lock di blok finally', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-lock-basic-'));
  const targetPath = path.join(tempDir, 'state.json');
  const lockPath = `${targetPath}.lock`;

  try {
    let activeCount = 0;
    let maxConcurrent = 0;
    const order = [];

    await Promise.all(
      [1, 2, 3, 4].map((num) =>
        withFileLock(targetPath, async () => {
          activeCount += 1;
          maxConcurrent = Math.max(maxConcurrent, activeCount);
          order.push(num);
          await new Promise((r) => setTimeout(r, 15));
          activeCount -= 1;
        })
      )
    );

    assert.equal(maxConcurrent, 1);
    assert.equal(order.length, 4);

    // Pastikan error tidak meninggalkan file .lock
    await assert.rejects(
      () =>
        withFileLock(targetPath, async () => {
          throw new Error('simulated failure');
        }),
      /simulated failure/
    );

    await assert.rejects(() => fs.stat(lockPath), { code: 'ENOENT' });

    const okAfterError = await withFileLock(targetPath, async () => 'recovered');
    assert.equal(okAfterError, 'recovered');
    await assert.rejects(() => fs.stat(lockPath), { code: 'ENOENT' });
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('withFileLock memulihkan stale lock dari PID mati dan TTL kadaluwarsa', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-lock-stale-'));
  const targetPath = path.join(tempDir, 'memory.md');
  const lockPath = `${targetPath}.lock`;

  try {
    // 1. Stale lock dari PID yang sudah tidak hidup
    await fs.writeFile(
      lockPath,
      JSON.stringify({ pid: 99999999, createdAt: Date.now() }),
      'utf8'
    );
    const deadPidResult = await withFileLock(
      targetPath,
      async () => 'dead-pid-recovered',
      { ttlMs: 10_000, timeoutMs: 2_000 }
    );
    assert.equal(deadPidResult, 'dead-pid-recovered');

    // 2. Stale lock dari PID hidup namun createdAt melampaui TTL 10 detik
    await fs.writeFile(
      lockPath,
      JSON.stringify({ pid: process.pid, createdAt: Date.now() - 15_000 }),
      'utf8'
    );
    const expiredResult = await withFileLock(
      targetPath,
      async () => 'ttl-recovered',
      { ttlMs: 10_000, timeoutMs: 2_000 }
    );
    assert.equal(expiredResult, 'ttl-recovered');

    await assert.rejects(() => fs.stat(lockPath), { code: 'ENOENT' });
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('2 child process menulis memory.md dan memory.json secara paralel tanpa lost update + validasi sha256', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-memory-mp-'));
  const mdPath = path.join(tempDir, 'memory.md');
  const jsonPath = path.join(tempDir, 'data', 'memory.json');
  const memoryModuleUrl = pathToFileURL(path.resolve('src/utils/memory.js')).href;

  try {
    await Promise.all([
      runNodeChild(memoryModuleUrl, {
        TEST_MD_PATH: mdPath,
        TEST_JSON_PATH: jsonPath,
        TEST_WORKER_ID: 'A',
        TEST_COUNT: '10',
        TEST_USER_ID: '200000000000000001',
      }),
      runNodeChild(memoryModuleUrl, {
        TEST_MD_PATH: mdPath,
        TEST_JSON_PATH: jsonPath,
        TEST_WORKER_ID: 'B',
        TEST_COUNT: '10',
        TEST_USER_ID: '200000000000000002',
      }),
    ]);

    const store = createMemoryStore({ mdPath, jsonPath, maxEntries: 200 });
    const synced = await store.sync();
    assert.equal(synced.memberProfiles.length, 2);
    assert.equal(synced.entries.length, 20);

    for (let i = 0; i < 10; i++) {
      assert.ok(
        synced.entries.some((e) => e.content === `Item_A_${i}`),
        `Missing Item_A_${i}`
      );
      assert.ok(
        synced.entries.some((e) => e.content === `Item_B_${i}`),
        `Missing Item_B_${i}`
      );
    }

    const rawMd = await fs.readFile(mdPath, 'utf8');
    const rawJson = JSON.parse(await fs.readFile(jsonPath, 'utf8'));
    const expectedSha = createHash('sha256').update(rawMd, 'utf8').digest('hex');

    assert.equal(rawJson.source.mdSha256, expectedSha);
    assert.equal(rawJson.entries.length, 20);
    assert.equal(rawJson.memberProfiles.length, 2);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('memory.js mendeteksi perubahan konten memory.md lewat sha256 meski mtimeMs dan size identik', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-memory-sha-'));
  const mdPath = path.join(tempDir, 'memory.md');
  const jsonPath = path.join(tempDir, 'data', 'memory.json');

  try {
    const store = createMemoryStore({ mdPath, jsonPath, maxEntries: 50 });
    await store.saveMemory({
      guildId: '900000000000000001',
      category: 'fact',
      content: 'Kode rahasia server adalah ABCD1234',
      invokerId: '111111111111111111',
      invokerName: 'Boss',
      invokerRole: 'super_admin',
    });

    const statBefore = await fs.stat(mdPath);
    const mdBefore = await fs.readFile(mdPath, 'utf8');
    const mdReplaced = mdBefore.replace('ABCD1234', 'WXYZ5678');
    assert.equal(Buffer.byteLength(mdReplaced, 'utf8'), Buffer.byteLength(mdBefore, 'utf8'));

    await fs.writeFile(mdPath, mdReplaced, 'utf8');
    // Paksa atime & mtime kembali persis seperti sebelumnya
    await fs.utimes(mdPath, statBefore.atime, statBefore.mtime);

    const synced = await store.sync();
    assert.equal(synced.entries[0].content, 'Kode rahasia server adalah WXYZ5678');
    const expectedSha = createHash('sha256').update(mdReplaced, 'utf8').digest('hex');
    assert.equal(synced.source.mdSha256, expectedSha);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('jsonStore melakukan atomic write, auto-reload mtimeMs+size, conflict check, dan tahan file JSON korup', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-jsonstore-'));
  const filePath = path.join(tempDir, 'config.json');

  try {
    const store = createJsonStore({
      filePath,
      defaultValue: () => ({ count: 1, label: 'awal' }),
      normalize: (raw) => ({
        count: Number(raw?.count) || 0,
        label: String(raw?.label || 'awal'),
      }),
    });

    const first = await store.read();
    assert.equal(first.bootstrapped, true);
    assert.deepEqual(first.data, { count: 1, label: 'awal' });

    const written = await store.write({ count: 2, label: 'kedua' }, { expectedHash: first.sha256 });
    assert.equal(written.ok, true);
    assert.deepEqual(written.data, { count: 2, label: 'kedua' });

    // Conflict dengan hash lama ditolak
    const conflict = await store.write({ count: 99, label: 'konflik' }, { expectedHash: first.sha256 });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.code, 'CONFLICT_MODIFIED');

    // Simulasi korupsi JSON di disk sementara: read() tetap mengembalikan snapshot valid terakhir
    await fs.writeFile(filePath, '{ broken json !!!', 'utf8');
    const duringCorrupt = await store.read();
    assert.equal(duringCorrupt.corrupted, true);
    assert.deepEqual(duringCorrupt.data, { count: 2, label: 'kedua' });

    // Pulihkan JSON valid di disk dengan tanggal lebih baru -> auto-reload
    await fs.writeFile(filePath, JSON.stringify({ count: 5, label: 'pulih' }), 'utf8');
    const future = new Date(Date.now() + 2000);
    await fs.utimes(filePath, future, future);
    const recovered = await store.read();
    assert.equal(recovered.corrupted, false);
    assert.deepEqual(recovered.data, { count: 5, label: 'pulih' });

    // Pastikan tidak ada file temp tertinggal
    const files = await fs.readdir(tempDir);
    assert.deepEqual(files, ['config.json']);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
