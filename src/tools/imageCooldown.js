export const DEFAULT_IMAGE_COOLDOWN_MS = 60_000;

// Map userId -> { readyAt, totalCooldownSeconds }
const cooldowns = new Map();
const inFlightUsers = new Set();

export function getImageCooldownMs() {
  const raw = process.env.IMAGE_COOLDOWN_SECONDS;
  if (raw !== undefined && raw.trim() !== '') {
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isNaN(parsed) && parsed >= 0) {
      return parsed * 1000;
    }
  }
  return DEFAULT_IMAGE_COOLDOWN_MS;
}

export function formatCooldownDurationLabel(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total === 0) return '0 detik';
  if (total < 60) return `${total} detik`;
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  if (rem === 0) {
    return `${total} detik (${mins} menit)`;
  }
  return `${total} detik (${mins} menit ${rem} detik)`;
}

export function formatCooldownHeaderLabel(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total > 0 && total % 60 === 0) {
    return `${total / 60} Menit`;
  }
  return `${total} Detik`;
}

export function formatCooldownShortLabel(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total > 0 && total % 60 === 0) {
    return `${total / 60} menit`;
  }
  if (total > 60) {
    const mins = Math.floor(total / 60);
    const rem = total % 60;
    return `${mins} menit ${rem} detik`;
  }
  return `${total} detik`;
}

export function buildImageCooldownMessage({
  remainingSeconds,
  readyAtUnix,
  totalCooldownSeconds = Math.round(getImageCooldownMs() / 1000),
}) {
  const total = Math.max(1, Math.round(Number(totalCooldownSeconds) || remainingSeconds || 60));
  const headerLabel = formatCooldownHeaderLabel(total);
  const bodyLabel = formatCooldownDurationLabel(total);

  return [
    `**Jeda Pembuatan Gambar (Cooldown ${headerLabel})**`,
    `Sabar sebentar, setelah selesai membuat atau mengedit gambar ada jeda wajib **${bodyLabel}** sebelum aku bisa melakukannya lagi.`,
    '',
    `**Stopwatch Cooldown:** **${remainingSeconds} detik** lagi (siap <t:${readyAtUnix}:R>)`,
    'Silakan kirim permintaan ulang setelah waktu jedanya selesai.',
  ].join('\n');
}

export function buildImageReadyMessage(totalCooldownSeconds = Math.round(getImageCooldownMs() / 1000)) {
  const shortLabel = formatCooldownShortLabel(totalCooldownSeconds);
  return `**Jeda ${shortLabel} sudah selesai.** Silakan kirim permintaan pembuatan atau edit gambar sekarang.`;
}

export function buildInFlightMessage() {
  return 'Permintaan gambarmu yang sebelumnya masih sedang aku kerjakan, tunggu sampai selesai terlebih dahulu.';
}

export function checkImageCooldown(userId, now = Date.now(), { bypass = false } = {}) {
  const id = String(userId || '');
  if (inFlightUsers.has(id)) {
    return {
      allowed: false,
      reason: 'in_flight',
      message: buildInFlightMessage(),
    };
  }

  if (bypass) {
    return { allowed: true, bypassed: true };
  }

  const entry = cooldowns.get(id);
  const readyAt = typeof entry === 'number' ? entry : entry?.readyAt;
  if (readyAt && readyAt > now) {
    const remainingMs = readyAt - now;
    const remainingSeconds = Math.max(1, Math.ceil(remainingMs / 1000));
    const readyAtUnix = Math.ceil(readyAt / 1000);
    const totalCooldownSeconds =
      (typeof entry === 'object' ? entry?.totalCooldownSeconds : null) ??
      Math.round(getImageCooldownMs() / 1000);

    return {
      allowed: false,
      reason: 'cooldown',
      remainingMs,
      remainingSeconds,
      totalCooldownSeconds,
      readyAt,
      readyAtUnix,
      message: buildImageCooldownMessage({
        remainingSeconds,
        readyAtUnix,
        totalCooldownSeconds,
      }),
    };
  }

  if (readyAt && readyAt <= now) {
    cooldowns.delete(id);
  }

  return { allowed: true };
}

export function acquireImageSlot(userId, now = Date.now(), { bypass = false } = {}) {
  const status = checkImageCooldown(userId, now, { bypass });
  if (!status.allowed) {
    return { ok: false, ...status };
  }
  inFlightUsers.add(String(userId));
  return { ok: true, bypassed: Boolean(bypass) };
}

export function completeImageSlot(
  userId,
  succeeded,
  ttlMs = getImageCooldownMs(),
  now = Date.now(),
  { bypass = false } = {}
) {
  const id = String(userId);
  inFlightUsers.delete(id);

  if (bypass || !succeeded || ttlMs <= 0) {
    return { readyAt: null, readyAtUnix: null, cooldownSeconds: 0 };
  }

  const readyAt = now + ttlMs;
  const totalCooldownSeconds = Math.max(1, Math.ceil(ttlMs / 1000));
  cooldowns.set(id, {
    readyAt,
    totalCooldownSeconds,
  });

  return {
    readyAt,
    readyAtUnix: Math.ceil(readyAt / 1000),
    cooldownSeconds: totalCooldownSeconds,
  };
}

export function clearImageCooldown(userId = null) {
  if (userId) {
    const id = String(userId).trim();
    const existed = cooldowns.delete(id);
    return {
      ok: true,
      clearedCount: existed ? 1 : 0,
      remainingCooldowns: cooldowns.size,
    };
  }

  const count = cooldowns.size;
  cooldowns.clear();
  return {
    ok: true,
    clearedCount: count,
    remainingCooldowns: 0,
  };
}

export function getImageCooldownSnapshot(now = Date.now()) {
  const activeCooldowns = [];
  for (const [userId, entry] of cooldowns.entries()) {
    const readyAt = typeof entry === 'number' ? entry : entry?.readyAt;
    if (!readyAt || readyAt <= now) {
      cooldowns.delete(userId);
      continue;
    }
    activeCooldowns.push({
      userId,
      readyAt,
      remainingSeconds: Math.max(1, Math.ceil((readyAt - now) / 1000)),
      totalCooldownSeconds:
        (typeof entry === 'object' ? entry?.totalCooldownSeconds : null) ??
        Math.round(getImageCooldownMs() / 1000),
    });
  }

  return {
    activeCooldowns,
    inFlightUserIds: [...inFlightUsers],
    count: activeCooldowns.length,
  };
}

export function clearAllImageCooldowns() {
  cooldowns.clear();
  inFlightUsers.clear();
}
