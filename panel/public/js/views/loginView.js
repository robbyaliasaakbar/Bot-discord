import { apiGet, apiPost } from '../api.js';
import { el, mount } from '../dom.js';
import { appState, setSessionState } from '../state.js';
import { icon } from '../components/icons.js';
import { toastError, toastInfo, toastSuccess } from '../components/toast.js';

export function mountLoginView(container, { onSuccess }) {
  let destroyed = false;
  let countdownTimer = null;
  let cooldownRemaining = 0;
  let submitting = false;
  let showPassword = false;

  const session = appState.session;
  const authConfigured = session.authConfigured !== false;
  const totpRequired = Boolean(session.totpRequired);
  const oauth2Enabled = Boolean(session.oauth2Enabled);

  const errorBanner = el('div', { className: 'alert-banner is-crimson mb-4', hidden: true });
  const errorText = el('span', null);
  errorBanner.appendChild(
    el('div', { className: 'alert-banner-copy' }, icon('alert', 16), errorText)
  );

  const passwordInput = el('input', {
    id: 'login-password',
    type: 'password',
    autocomplete: 'current-password',
    placeholder: 'Masukkan password panel…',
    required: true,
    disabled: !authConfigured,
  });

  const toggleEyeBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-sm',
      'aria-label': 'Tampilkan atau sembunyikan password',
      onClick: () => {
        showPassword = !showPassword;
        passwordInput.type = showPassword ? 'text' : 'password';
        toggleEyeBtn.setAttribute(
          'aria-label',
          showPassword ? 'Sembunyikan password' : 'Tampilkan password'
        );
      },
    },
    icon('eye', 16)
  );

  const totpInput = el('input', {
    id: 'login-totp',
    type: 'text',
    inputMode: 'numeric',
    autocomplete: 'one-time-code',
    maxLength: '6',
    className: 'mono',
    placeholder: '6 digit kode TOTP',
    disabled: !authConfigured,
  });

  const submitBtn = el(
    'button',
    {
      type: 'submit',
      className: 'btn btn-primary btn-block',
      disabled: !authConfigured,
    },
    icon('lock', 15),
    'Masuk ke Panel'
  );

  function setError(msg) {
    if (!msg) {
      errorBanner.hidden = true;
      errorText.textContent = '';
    } else {
      errorBanner.hidden = false;
      errorText.textContent = msg;
    }
  }

  function startCooldown(seconds) {
    if (countdownTimer) clearInterval(countdownTimer);
    cooldownRemaining = Math.max(1, Math.ceil(Number(seconds) || 1));
    submitBtn.disabled = true;

    const renderCountdown = () => {
      if (destroyed) return;
      if (cooldownRemaining <= 0) {
        clearInterval(countdownTimer);
        countdownTimer = null;
        submitBtn.disabled = !authConfigured || submitting;
        submitBtn.replaceChildren(icon('lock', 15), 'Masuk ke Panel');
        setError('');
        return;
      }
      setError(`Terlalu banyak percobaan gagal. Tunggu ${cooldownRemaining} detik sebelum mencoba lagi.`);
      submitBtn.replaceChildren(
        el('span', { className: 'mono' }, `Terkunci (${cooldownRemaining}s)`)
      );
      cooldownRemaining -= 1;
    };

    renderCountdown();
    countdownTimer = setInterval(renderCountdown, 1000);
  }

  async function handleSubmit(ev) {
    ev.preventDefault();
    if (!authConfigured || submitting || cooldownRemaining > 0) return;

    const password = passwordInput.value;
    const totpCode = totpRequired ? totpInput.value.trim() : undefined;

    if (!password) {
      setError('Password panel wajib diisi.');
      passwordInput.focus();
      return;
    }
    if (totpRequired && !/^\d{6}$/.test(totpCode || '')) {
      setError('Kode TOTP harus berupa 6 digit angka.');
      totpInput.focus();
      return;
    }

    submitting = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Memverifikasi…';
    setError('');

    try {
      const data = await apiPost(
        '/api/auth/login',
        totpRequired ? { password, totpCode } : { password },
        { skipAuthRedirect: true }
      );
      if (destroyed) return;
      setSessionState({
        ...appState.session,
        authenticated: true,
        csrfToken: data.csrfToken,
        user: data.user,
      });
      toastSuccess('Sesi panel aktif. Selamat datang kembali, Mas.');
      onSuccess?.();
    } catch (err) {
      if (destroyed) return;
      if (err.status === 429 || err.code === 'RATE_LIMITED') {
        startCooldown(err.retryAfterSeconds || 60);
      } else {
        setError(err.message);
        if (err.code === 'INVALID_TOTP' || err.code === 'TOTP_REQUIRED') {
          totpInput.focus();
        } else {
          passwordInput.focus();
        }
      }
    } finally {
      if (!destroyed) {
        submitting = false;
        if (cooldownRemaining <= 0) {
          submitBtn.disabled = !authConfigured;
          submitBtn.replaceChildren(icon('lock', 15), 'Masuk ke Panel');
        }
      }
    }
  }

  async function handleOAuthClick() {
    try {
      await apiGet('/api/auth/discord', { skipAuthRedirect: true });
    } catch (err) {
      toastInfo(err.message, 'Discord OAuth2');
    }
  }

  const form = el(
    'form',
    { className: 'form-stack', onSubmit: handleSubmit },
    el(
      'div',
      { className: 'field-group' },
      el('label', { className: 'field-label', htmlFor: 'login-password' }, 'Password Panel'),
      el('div', { className: 'input-row' }, passwordInput, toggleEyeBtn)
    ),
    totpRequired
      ? el(
          'div',
          { className: 'field-group' },
          el('label', { className: 'field-label', htmlFor: 'login-totp' }, 'Kode Autentikator (TOTP)'),
          totpInput,
          el('p', { className: 'field-help' }, 'Masukkan 6 digit kode aktif dari aplikasi autentikator.')
        )
      : null,
    submitBtn,
    oauth2Enabled
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-block',
            onClick: handleOAuthClick,
          },
          'Masuk via Discord OAuth2'
        )
      : null
  );

  const notConfiguredCard = !authConfigured
    ? el(
        'div',
        { className: 'alert-banner is-crimson mb-4' },
        el(
          'div',
          { className: 'alert-banner-copy' },
          icon('alert', 18),
          el(
            'div',
            null,
            el('strong', null, 'Password Panel Belum Dikonfigurasi'),
            el(
              'p',
              { className: 'mt-2 mb-2' },
              'Server panel berjalan dalam mode fail-closed. Jalankan perintah berikut di terminal project untuk mengatur password:'
            ),
            el('code', { className: 'md-code-inline' }, 'npm run panel:password')
          )
        )
      )
    : null;

  const stage = el(
    'main',
    { className: 'login-stage' },
    el(
      'section',
      { className: 'login-monolith', 'aria-labelledby': 'login-title' },
      el(
        'div',
        { className: 'login-monolith-head' },
        el('p', { className: 'eyebrow-pill' }, '00 / AUTENTIKASI PANEL'),
        el('h1', { id: 'login-title', className: 'brand-heading' }, 'AISYAH'),
        el(
          'p',
          { className: 'editorial-lead' },
          'Atelier kendali lokal untuk prompt, memori, izin tool, dan pemutar musik.'
        )
      ),
      notConfiguredCard,
      errorBanner,
      form,
      el(
        'div',
        { className: 'login-monolith-foot' },
        el('span', { className: 'label-nippo' }, `MODE: ${session.authMode || 'local'}`),
        el('span', { className: 'mono' }, totpRequired ? '2FA: TOTP AKTIF' : 'SESSION HTTPONLY')
      )
    )
  );

  mount(container, stage);
  if (authConfigured) {
    passwordInput.focus();
  }

  return () => {
    destroyed = true;
    if (countdownTimer) clearInterval(countdownTimer);
  };
}
