const SECRET_ASSIGNMENT_RE =
  /\b(DISCORD_TOKEN|OPENAI_API_KEY|OPENAI_IMAGE_API_KEY|PANEL_PASSWORD_HASH|PANEL_SESSION_SECRET|PANEL_ORIGIN_SECRET|PANEL_TOTP_SECRET|PANEL_DISCORD_CLIENT_SECRET)\s*=\s*([^\s"'`]+|"[^"]*"|'[^']*')/gi;

const DISCORD_TOKEN_RE = /\b[A-Za-z0-9_-]{24,28}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}\b/g;
const OPENAI_KEY_RE = /\bsk-[A-Za-z0-9_-]{16,}\b/g;
const BEARER_RE = /\b(Bearer)\s+[A-Za-z0-9._~+/-]+=*/gi;
const SCRYPT_RE = /\bscrypt:[a-f0-9]+:[a-f0-9]+/gi;

export function redactSecrets(input, extraSecrets = []) {
  if (input === null || input === undefined) return '';
  let text = String(input);
  if (!text) return text;

  for (const secret of extraSecrets) {
    const val = typeof secret === 'string' ? secret.trim() : '';
    if (val.length >= 6 && text.includes(val)) {
      text = text.split(val).join('[REDACTED]');
    }
  }

  text = text.replace(SECRET_ASSIGNMENT_RE, '$1=[REDACTED]');
  text = text.replace(DISCORD_TOKEN_RE, '[REDACTED_DISCORD_TOKEN]');
  text = text.replace(OPENAI_KEY_RE, '[REDACTED_API_KEY]');
  text = text.replace(BEARER_RE, '$1 [REDACTED]');
  text = text.replace(SCRYPT_RE, 'scrypt:[REDACTED]');

  return text;
}
