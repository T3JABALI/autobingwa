import { useEffect } from 'react';
import { SplashScreen } from '@capacitor/splash-screen';
import { useAuth } from './AuthContext';
import AuthPage from './AuthPage';
import AdminApp from '../admin/AdminApp';

export default function Gate({ children }) {
  const { user, role, loading, logout } = useAuth();

  // The launch logo stays until we know what to show: sign-in page, admin screen or the app
  const ready = !loading && (!user || role !== undefined);
  useEffect(() => {
    if (ready) SplashScreen.hide({ fadeOutDuration: 200 }).catch(() => {});
  }, [ready]);

  if (!ready) return null; // the launch logo is still covering the screen
  if (!user) return <AuthPage />;
  if (role === 'admin') return <AdminApp email={user.email} logout={logout} />;
  return children;
}