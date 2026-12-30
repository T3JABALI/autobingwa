import { useEffect, useState } from 'react';
import { claimPhone, rejectPhone, startAutoBackup } from '../../lib/backup';
import { SplashScreen } from '@capacitor/splash-screen';
import { useAuth } from './AuthContext';
import AuthPage from './AuthPage';
import AdminApp from '../admin/AdminApp';
import { App as CapApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { supabase } from '../../lib/supabase';

export default function Gate({ children }) {
  const { user, role, loading, logout } = useAuth();

  // The launch logo stays until we know what to show: sign-in page, admin screen or the app
  const ready = !loading && (!user || role !== undefined);
  useEffect(() => {
    if (ready) SplashScreen.hide({ fadeOutDuration: 200 }).catch(() => {});
  }, [ready]);

  // Finishes Google sign-in when Android brings the user back to the app
  useEffect(() => {
    const sub = CapApp.addListener('appUrlOpen', async ({ url }) => {
      if (!url || !url.startsWith('com.autobingwa.app://auth-callback')) return;
      try { await Browser.close(); } catch (e) { /* already closed */ }
      try {
        const code = new URL(url).searchParams.get('code');
        if (code) {
          await supabase.auth.exchangeCodeForSession(code);
        } else {
          const h = new URLSearchParams(url.split('#')[1] || '');
          const access_token = h.get('access_token');
          const refresh_token = h.get('refresh_token');
          if (access_token && refresh_token) await supabase.auth.setSession({ access_token, refresh_token });
        }
      } catch (e) { /* user stays on the sign-in page */ }
    });
    return () => { sub.then((s) => s.remove()); };
  }, []);

  const [phone, setPhone] = useState({ id: null, error: '' });
  useEffect(() => {
    // Signed out: forget the last check, so the next login is checked from scratch
    if (!user) { setPhone({ id: null, error: '' }); return; }
    if (!role || role === 'admin') return;
    let alive = true;
    claimPhone(user.id)
      .then(() => alive && setPhone({ id: user.id, error: '' }))
      .catch(async (e) => {
        await rejectPhone(e.message).catch(() => {}); // sends them to the login page with the reason
        if (alive) setPhone({ id: user.id, error: e.message }); // only shows if sign-out failed
      });
    return () => { alive = false; };
  }, [user?.id, role]);

  useEffect(() => {
    if (user && phone.id === user.id && !phone.error) return startAutoBackup();
  }, [phone, user?.id]);

  if (!user) return ready ? <AuthPage /> : null;
  if (!ready) return <AuthPage checking />;
  if (role === 'admin') return <AdminApp email={user.email} logout={logout} />;
  if (phone.error) return <AuthPage />;
  // A phone that already has this account's data opens at once and is checked in the background
  const mine = localStorage.getItem('ab_data_owner') === user.id;
  if (!mine && phone.id !== user.id) return <AuthPage checking />;
  return children;
}