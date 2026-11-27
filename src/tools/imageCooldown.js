export const DEFAULT_IMAGE_COOLDOWN_MS = 60_000;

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

export function buildImageCooldownMessage({ remainingSeconds, readyAtUnix }) {
  return [
    '⏳ **Jeda Pembuatan Gambar (Cooldown 1 Menit)**',
    'Maaf ya, setelah selesai bikin/edit gambar ada jeda wajib **60 detik (1 menit)** sebelum bisa bikin gambar lagi.',
    '',
    `⏱️ **Stopwatch Cooldown:** **${remainingSeconds} detik** lagi (siap <t:${readyAtUnix}:R>)`,
    '👉 Silakan **minta bikin ulang lagi** setelah waktu jedanya habis ya!',
  ].join('\n');
}

export function buildImageReadyMessage() {
  return '✅ **Jeda 1 menit sudah habis!** Silakan kirim permintaan bikin/edit gambar ulang sekarang ya.';
}

export function buildInFlightMessage() {
  return '⏳ Permintaan gambar kamu sebelumnya masih sedang diproses ya, tunggu sampai selesai dulu!';
}

export function checkImageCooldown(userId, now = Date.now()) {
  const id = String(userId || '');
  if (inFlightUsers.has(id)) {
    return {
      allowed: false,
      reason: 'in_flight',
      message: buildInFlightMessage(),
    };
  }

  const readyAt = cooldowns.get(id);
  if (readyAt && readyAt > now) {
    const remainingMs = readyAt - now;
    const remainingSeconds = Math.max(1, Math.ceil(remainingMs / 1000));
    const readyAtUnix = Math.ceil(readyAt / 1000);
    return {
      allowed: false,
      reason: 'cooldown',
      remainingMs,
      remainingSeconds,
      readyAt,
      readyAtUnix,
      message: buildImageCooldownMessage({ remainingSeconds, readyAtUnix }),
    };
  }

  return { allowed: true };
}

export function acquireImageSlot(userId, now = Date.now()) {
  const status = checkImageCooldown(userId, now);
  if (!status.allowed) {
    return { ok: false, ...status };
  }
  inFlightUsers.add(String(userId));
  return { ok: true };
}

export function completeImageSlot(
  userId,
  succeeded,
  ttlMs = getImageCooldownMs(),
  now = Date.now()
) {
  const id = String(userId);
  inFlightUsers.delete(id);

  if (!succeeded || ttlMs <= 0) {
    return { readyAt: null, readyAtUnix: null, cooldownSeconds: 0 };
  }

  const readyAt = now + ttlMs;
  cooldowns.set(id, readyAt);
  return {
    readyAt,
    readyAtUnix: Math.ceil(readyAt / 1000),
    cooldownSeconds: Math.ceil(ttlMs / 1000),
  };
}

export function clearAllImageCooldowns() {
  cooldowns.clear();
  inFlightUsers.clear();
}
