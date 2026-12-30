import { useState, useEffect } from 'react';
import { supabase } from '../../lib/supabase';
import { pinToPassword } from './pin';
import './auth.css';
import '../home/abExtras.css';
import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import logo from '../../../assets/icon-only.png';
const isPin = (p) => /^\d{5}$/.test(p);
const API = (import.meta.env.VITE_TOKEN_API || '').replace(/\/+$/, '')

// Ties a new agent to the referral code they signed up with. Silent: it never blocks or shows an error.
async function attachReferral() {
  try {
    const { data } = await supabase.auth.getSession();
    const token = data.session && data.session.access_token;
    if (!token || !API) return;
    await fetch(API + '/referral/attach', { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
  } catch (e) { /* tried again at the next login */ }
}
const GoogleIcon = () => (
  <svg className="au-gicon" viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
  </svg>
);
const TITLES = {
  login: 'Welcome back',
  signup: 'Create account',
  verify: 'Verify your email',
  forgot: 'Forgot PIN',
  reset: 'Set a new PIN',
};

export default function AuthPage({ checking = false }) {
  const [mode, setMode] = useState('login'); // login | signup | verify | forgot | reset
  const [email, setEmail] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [code, setCode] = useState('');
  const [refCode, setRefCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (checking) return;
    const message = sessionStorage.getItem('ab_auth_error');
    if (message) { setError(message); sessionStorage.removeItem('ab_auth_error'); }
  }, [checking]);
  const [info, setInfo] = useState('');

  const go = (m) => { setMode(m); setError(''); setInfo(''); };
  const digits = (set, max) => (e) => set(e.target.value.replace(/\D/g, '').slice(0, max));

  const run = async (fn) => {
    setBusy(true); setError(''); setInfo('');
    try { await fn(); } catch (e) { setError(e.message || 'Something went wrong.'); }
    setBusy(false);
  };

  const checkNewPin = () => {
    if (!isPin(pin)) throw new Error('PIN must be exactly 5 digits.');
    if (pin !== pin2) throw new Error('The two PINs do not match.');
  };

  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      if (mode === 'signup') {
        checkNewPin();
        // Optional referral code: checked first so a typo is caught before the account is made
        const rc = refCode.trim().toUpperCase();
        if (rc) {
          if (!/^[A-Z0-9]{5}$/.test(rc)) throw new Error('A referral code has 5 letters or numbers.');
          const chk = await fetch(API + '/referral/check/' + rc).then((r) => r.json()).catch(() => null);
          if (!chk) throw new Error('Could not check the referral code. Check your internet and try again.');
          if (!chk.ok) throw new Error('That referral code does not exist. Check it or leave it empty.');
        }
        const { data, error } = await supabase.auth.signUp({
          email,
          password: pinToPassword(pin),
          options: rc ? { data: { ref_code: rc } } : undefined,
        });
        if (error) throw error;
        if (data.user && data.user.identities?.length === 0)
          throw new Error('An account with this email already exists. Please log in.');
        setMode('verify');
        setInfo('We sent a code to ' + email);
      } else if (mode === 'login') {
        if (!isPin(pin)) throw new Error('Enter your 5-digit PIN.');
        const { error } = await supabase.auth.signInWithPassword({ email, password: pinToPassword(pin) });
        if (error) {
          if (/not confirmed/i.test(error.message)) {
            await supabase.auth.resend({ type: 'signup', email });
            setMode('verify');
            setInfo('Your email is not verified. We sent a new code to ' + email);
            return;
          }
          throw new Error('Wrong email or PIN.');
        }
        attachReferral();
      } else if (mode === 'verify') {
        const { error } = await supabase.auth.verifyOtp({ email, token: code, type: 'email' });
        if (error) throw new Error('Wrong or expired code. Try again.');
        attachReferral();
      } else if (mode === 'forgot') {
        const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
        if (error) throw new Error('Could not send a code. Check the email and try again.');
        setMode('reset');
        setInfo('We sent a code to ' + email);
      } else if (mode === 'reset') {
        checkNewPin();
        const { error } = await supabase.auth.verifyOtp({ email, token: code, type: 'email' });
        if (error) throw new Error('Wrong or expired code. Try again.');
        const { error: e2 } = await supabase.auth.updateUser({ password: pinToPassword(pin) });
        if (e2) throw e2;
      }
    });
  };

  const resend = () => run(async () => {
    const { error } = mode === 'verify'
      ? await supabase.auth.resend({ type: 'signup', email })
      : await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
    if (error) throw error;
    setInfo('A new code was sent.');
  });
    const googleLogin = () => run(async () => {
    const native = Capacitor.isNativePlatform();
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: native ? 'com.autobingwa.app://auth-callback' : window.location.origin,
        skipBrowserRedirect: native,
      },
    });
    if (error) throw error;
    if (native && data && data.url) await Browser.open({ url: data.url });
  });

  const showEmail = mode === 'login' || mode === 'signup' || mode === 'forgot';
  const showPin = mode === 'login' || mode === 'signup' || mode === 'reset';
  const showPin2 = mode === 'signup' || mode === 'reset';
  const showCode = mode === 'verify' || mode === 'reset';

  return (
    <div className="au-wrap">
      <form className="au-card" onSubmit={submit}>
        <div className="au-brandbox">
          <img className="au-logo" src={logo} alt="AutoBingwa" />
          <div className="au-brand">Auto<span>Bingwa</span></div>
        </div>
        <h1 className="au-title">{TITLES[mode]}</h1>

        {showEmail && (
          <input className="au-input" type="email" placeholder="Email" autoComplete="email"
            value={email} onChange={(e) => setEmail(e.target.value)} required />
        )}
{showCode && (
  <input className="au-input au-code" inputMode="numeric" maxLength={8}
    placeholder="Code from email"
    value={code} onChange={digits(setCode, 8)} required />
)}
{showPin && (
  <>
    <div className="au-row">
      <input className="au-input au-code" type="password" inputMode="numeric" maxLength={5}
        placeholder={mode === 'reset' ? 'New PIN' : 'PIN'}
        value={pin} onChange={digits(setPin, 5)} required />
      {showPin2 && (
        <input className="au-input au-code" type="password" inputMode="numeric" maxLength={5}
          placeholder="Confirm PIN" value={pin2} onChange={digits(setPin2, 5)} required />
      )}
    </div>
    {showPin2 && <p className="au-hint">Choose a 5-digit PIN you will remember</p>}
  </>
)}
{mode === 'signup' && (
  <input className="au-input au-code" maxLength={5} autoCapitalize="characters"
    placeholder="Referral code (optional)"
    value={refCode}
    onChange={(e) => setRefCode(e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 5))} />
)}

        {info && <div className="au-info">{info}</div>}
        {error && <div className="au-error">{error}</div>}

               <button className="au-btn" disabled={busy || checking}>
          {busy || checking ? 'Please wait…' : { login: 'Log in', signup: 'Sign up', verify: 'Verify', forgot: 'Send code', reset: 'Save new PIN' }[mode]}
        </button>
        {(mode === 'login' || mode === 'signup') && (
          <>
            <div className="au-or"><span>or</span></div>
            <button type="button" className="au-google" onClick={googleLogin} disabled={busy || checking}>
              <GoogleIcon />
              Continue with Google
            </button>
          </>
        )}
        {(mode === 'verify' || mode === 'reset') && (
          <button type="button" className="au-link" onClick={resend} disabled={busy}>Resend code</button>
        )}
        {mode === 'login' && (
          <>
            <button type="button" className="au-link" onClick={() => go('forgot')}>Forgot PIN?</button>
            <button type="button" className="au-link" onClick={() => go('signup')}>New here? Create an account</button>
          </>
        )}
        {mode !== 'login' && (
          <button type="button" className="au-link" onClick={() => go('login')}>Back to log in</button>
        )}
      </form>
    </div>
  );
}