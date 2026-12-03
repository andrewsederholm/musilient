// Settings › Account email, for admins on a password account (server/src/
// auth.ts). The email links the account to its owner's first single sign-on;
// a linked account's email comes from the provider, so it only shows here.
import React, { useEffect, useState } from 'react';
import { t } from '../i18n.js';

export function AccountEmail({ jf, notify }) {
  const [info, setInfo] = useState(null); // { email, sso }
  const [editing, setEditing] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { jf.accountEmail().then(setInfo).catch(() => {}); }, [jf]);
  if (!info) return null;

  const close = () => { setEditing(false); setPassword(''); setErr(null); };
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      const r = await jf.setAccountEmail(password, email.trim());
      setInfo({ ...info, email: r.email }); close(); notify?.(t('Email saved'));
    } catch (e2) { setErr(String(e2?.message || e2).replace(/^\d{3}: /, '')); } finally { setBusy(false); }
  };

  return (
    <section className="settings-section twofactor">
      <h2>{t('Account email')}</h2>
      {!editing ? (
        <>
          <div className="settings-name-sm">{info.email || t('No email set')}</div>
          <div className="settings-hint">
            {info.sso
              ? t('This account signs in with single sign-on; its email comes from there.')
              : t('Your first single sign-on with this email signs you in to this account.')}
          </div>
          {!info.sso && (
            <div className="twofactor-actions">
              <button type="button" className="btn-secondary" onClick={() => { setEmail(info.email); setEditing(true); }}>{info.email ? t('Change') : t('Add email')}</button>
            </div>
          )}
        </>
      ) : (
        <form className="twofactor-form" onSubmit={save}>
          <input className="settings-input" type="email" aria-label={t('Email')} placeholder="you@example.com" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
          <input className="settings-input" type="password" aria-label={t('Password')} placeholder={t('Password')} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <div className="settings-hint">{t('Enter your password to save. Leave the email empty to remove it.')}</div>
          {err && <div className="banner error">{err}</div>}
          <div className="twofactor-actions">
            <button className="btn-secondary" disabled={busy || !password}>{t('Save')}</button>
            <button type="button" className="linkbtn" onClick={close}>{t('Cancel')}</button>
          </div>
        </form>
      )}
    </section>
  );
}
