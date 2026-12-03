// Settings › Two-step sign-in, for accounts that sign in with a password
// (server/src/auth.ts, totp.ts). Accounts that only use single sign-on get
// their second step from the provider, so they don't see this.
import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { t } from '../i18n.js';

// "ABCD EFGH …": easier to type into an app than one long string.
const grouped = (s) => s.replace(/(.{4})/g, '$1 ').trim();
const clean = (e) => String(e?.message || e).replace(/^\d{3}: /, '');

export function TwoFactor({ jf, notify }) {
  const [status, setStatus] = useState(null); // { enabled, recoveryLeft, sso }
  const [step, setStep] = useState(null); // null | 'password' | 'scan' | 'codes' | 'recovery' | 'disable'
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState(null); // { secret, uri, qr }
  const [codes, setCodes] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = () => jf.twoFactorStatus().then(setStatus).catch(() => {});
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!status || (status.sso && !status.enabled)) return null;

  const reset = () => { setStep(null); setPassword(''); setCode(''); setSetup(null); setErr(null); };
  const run = async (fn) => { setBusy(true); setErr(null); try { await fn(); } catch (e) { setErr(clean(e)); } finally { setBusy(false); } };
  const copy = async (text, what) => { try { await navigator.clipboard.writeText(text); notify?.(t('{what} copied', { what })); } catch { /* no clipboard */ } };
  const download = (list) => {
    const blob = new Blob([`${t('Musilient recovery codes for {name}', { name: jf.user?.name || '' })}\n${t('Each works once, in place of an authenticator code.')}\n\n${list.join('\n')}\n`], { type: 'text/plain' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'musilient-recovery-codes.txt'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const start = () => run(async () => {
    const s = await jf.twoFactorSetup(password);
    const qr = await QRCode.toDataURL(s.uri, { margin: 1, width: 220, errorCorrectionLevel: 'M' });
    setSetup({ ...s, qr }); setPassword(''); setStep('scan');
  });
  const enable = () => run(async () => {
    const r = await jf.twoFactorEnable(code.trim());
    setCodes(r.recoveryCodes); setCode(''); setSetup(null); setStep('codes'); load();
  });
  const confirm = () => run(async () => {
    if (step === 'disable') {
      await jf.twoFactorDisable(password, code.trim());
      reset(); load(); notify?.(t('Two-step sign-in is off'));
    } else {
      const r = await jf.twoFactorRecovery(password, code.trim());
      setCodes(r.recoveryCodes); setPassword(''); setCode(''); setStep('codes'); load();
    }
  });
  const submit = (fn) => (e) => { e.preventDefault(); fn(); };

  return (
    <section className="settings-section twofactor">
      <h2>{t('Two-step sign-in')}</h2>

      {step === null && (
        <>
          <div className="settings-hint">
            {status.enabled
              ? t('On. Signing in with your password also asks for a code from your authenticator app. {n} recovery codes left.', { n: status.recoveryLeft })
              : t('Off. Turn it on to also ask for a code from an authenticator app (Bitwarden, 1Password, Google Authenticator…) after your password.')}
          </div>
          {status.enabled && <div className="settings-hint">{t('The phone apps and Home Assistant can’t sign in to this account with a password while it’s on. Devices already signed in stay signed in.')}</div>}
          <div className="twofactor-actions">
            {status.enabled ? (
              <>
                <button type="button" className="btn-secondary" onClick={() => setStep('recovery')}>{t('New recovery codes')}</button>
                <button type="button" className="btn-secondary" onClick={() => setStep('disable')}>{t('Turn off')}</button>
              </>
            ) : (
              <button type="button" className="btn-secondary" onClick={() => setStep('password')}>{t('Turn on')}</button>
            )}
          </div>
        </>
      )}

      {step === 'password' && (
        <form className="twofactor-form" onSubmit={submit(start)}>
          <label className="settings-hint" htmlFor="tf-pw">{t('Enter your password to continue.')}</label>
          <input id="tf-pw" className="settings-input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
          {err && <div className="banner error">{err}</div>}
          <div className="twofactor-actions">
            <button className="btn-secondary" disabled={busy || !password}>{t('Continue')}</button>
            <button type="button" className="linkbtn" onClick={reset}>{t('Cancel')}</button>
          </div>
        </form>
      )}

      {step === 'scan' && setup && (
        <form className="twofactor-form" onSubmit={submit(enable)}>
          <div className="settings-hint">{t('1. Scan this with your authenticator app. Can’t scan? Copy the setup key into the app instead.')}</div>
          <div className="twofactor-setup">
            <img className="twofactor-qr" src={setup.qr} alt={t('QR code for your authenticator app')} width="180" height="180" />
            <div className="twofactor-key">
              <span className="settings-hint">{t('Setup key')}</span>
              <code>{grouped(setup.secret)}</code>
              <div className="twofactor-actions">
                <button type="button" className="btn-secondary" onClick={() => copy(setup.secret, t('Setup key'))}>{t('Copy key')}</button>
                <a className="btn-secondary" href={setup.uri}>{t('Open in app')}</a>
              </div>
              <span className="settings-hint">{t('Time-based, 6 digits, every 30 seconds.')}</span>
            </div>
          </div>
          <label className="settings-hint" htmlFor="tf-code">{t('2. Enter the 6-digit code the app shows.')}</label>
          <input id="tf-code" className="settings-input twofactor-code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123456" value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
          {err && <div className="banner error">{err}</div>}
          <div className="twofactor-actions">
            <button className="btn-secondary" disabled={busy || code.trim().length < 6}>{t('Turn on')}</button>
            <button type="button" className="linkbtn" onClick={reset}>{t('Cancel')}</button>
          </div>
        </form>
      )}

      {step === 'codes' && codes && (
        <div className="twofactor-form">
          <div className="settings-hint"><b>{t('Save these recovery codes now.')}</b> {t('Each one signs you in once if you lose your authenticator. They won’t be shown again.')}</div>
          <ol className="twofactor-codes">{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ol>
          <div className="twofactor-actions">
            <button type="button" className="btn-secondary" onClick={() => copy(codes.join('\n'), t('Recovery codes'))}>{t('Copy all')}</button>
            <button type="button" className="btn-secondary" onClick={() => download(codes)}>{t('Download')}</button>
            <button type="button" className="btn-secondary" onClick={() => { setCodes(null); reset(); }}>{t('I’ve saved them')}</button>
          </div>
        </div>
      )}

      {(step === 'recovery' || step === 'disable') && (
        <form className="twofactor-form" onSubmit={submit(confirm)}>
          <div className="settings-hint">
            {step === 'disable'
              ? t('To turn two-step sign-in off, enter your password and a code from your authenticator app (or a recovery code).')
              : t('New recovery codes replace the old ones. Enter your password and a code from your authenticator app (or a recovery code).')}
          </div>
          <input className="settings-input" type="password" aria-label={t('Password')} placeholder={t('Password')} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
          <input className="settings-input twofactor-code" aria-label={t('Code')} placeholder={t('Code')} autoComplete="one-time-code" spellCheck="false" autoCapitalize="none" maxLength={40} value={code} onChange={(e) => setCode(e.target.value)} />
          {err && <div className="banner error">{err}</div>}
          <div className="twofactor-actions">
            <button className="btn-secondary" disabled={busy || !password || !code.trim()}>{step === 'disable' ? t('Turn off') : t('Make new codes')}</button>
            <button type="button" className="linkbtn" onClick={reset}>{t('Cancel')}</button>
          </div>
        </form>
      )}
    </section>
  );
}
