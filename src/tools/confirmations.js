import { randomBytes } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';

export const DESTRUCTIVE_TOOLS = new Set([
  'purge_messages',
  'kick_member',
  'ban_member',
  'delete_role',
  'delete_channel',
  'clear_memories',
]);

export const CONFIRMATION_TTL_MS = 60_000;
const CONFIRM_YES_PREFIX = 'confirm_yes:';
const CONFIRM_NO_PREFIX = 'confirm_no:';

const pendingConfirmations = new Map();

export function getConfirmationTtlMs(settings) {
  const ttlSeconds = Number(settings?.confirmations?.ttlSeconds);
  if (Number.isFinite(ttlSeconds) && ttlSeconds >= 1) {
    return Math.round(ttlSeconds * 1000);
  }
  return CONFIRMATION_TTL_MS;
}

export function createPendingConfirmation({
  toolName,
  args,
  summary,
  invokerId,
  guildId,
  channelId,
  triggerMessageId,
  ttlMs = CONFIRMATION_TTL_MS,
}) {
  const effectiveTtlMs =
    Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0
      ? Math.round(Number(ttlMs))
      : CONFIRMATION_TTL_MS;
  const id = randomBytes(6).toString('hex');
  const entry = {
    id,
    toolName,
    args,
    summary,
    invokerId,
    guildId,
    channelId,
    triggerMessageId,
    ttlMs: effectiveTtlMs,
    ttlSeconds: Math.max(1, Math.round(effectiveTtlMs / 1000)),
    createdAt: Date.now(),
    expiresAt: Date.now() + effectiveTtlMs,
    timer: null,
  };

  pendingConfirmations.set(id, entry);
  return entry;
}

export function attachConfirmationExpiry(id, onExpire) {
  const entry = pendingConfirmations.get(id);
  if (!entry) return;

  const remainingMs = Math.max(0, entry.expiresAt - Date.now());
  const timer = setTimeout(async () => {
    const current = pendingConfirmations.get(id);
    if (!current) return;
    pendingConfirmations.delete(id);
    if (typeof onExpire === 'function') {
      try {
        await onExpire(current);
      } catch {
        // Abaikan jika pesan sudah dihapus atau channel tidak dapat diakses
      }
    }
  }, remainingMs);

  timer.unref?.();
  entry.timer = timer;
}

export function inspectPendingConfirmation(id) {
  return pendingConfirmations.get(id) || null;
}

export function consumePendingConfirmation(id, actorId, now = Date.now()) {
  const entry = pendingConfirmations.get(id);
  if (!entry) {
    return { status: 'not_found' };
  }

  if (now > entry.expiresAt) {
    if (entry.timer) clearTimeout(entry.timer);
    pendingConfirmations.delete(id);
    return { status: 'expired', entry };
  }

  if (entry.invokerId !== String(actorId)) {
    return { status: 'unauthorized' };
  }

  if (entry.timer) clearTimeout(entry.timer);
  pendingConfirmations.delete(id);
  return { status: 'ok', entry };
}

export function clearAllPendingConfirmations() {
  for (const entry of pendingConfirmations.values()) {
    if (entry.timer) clearTimeout(entry.timer);
  }
  pendingConfirmations.clear();
}

export function parseConfirmationCustomId(customId) {
  const raw = String(customId || '');
  if (raw.startsWith(CONFIRM_YES_PREFIX)) {
    const id = raw.slice(CONFIRM_YES_PREFIX.length);
    return id ? { decision: 'yes', id } : null;
  }
  if (raw.startsWith(CONFIRM_NO_PREFIX)) {
    const id = raw.slice(CONFIRM_NO_PREFIX.length);
    return id ? { decision: 'no', id } : null;
  }
  return null;
}

export function buildConfirmationRow(id, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${CONFIRM_YES_PREFIX}${id}`)
      .setLabel('Yes')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId(`${CONFIRM_NO_PREFIX}${id}`)
      .setLabel('No')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled)
  );
}
