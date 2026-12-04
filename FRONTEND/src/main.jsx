import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { SplashScreen } from '@capacitor/splash-screen'
import './styles.css'
import './theme.css'
import { AuthProvider } from './features/auth/AuthContext'
import Gate from './features/auth/Gate'
import { initTransactions } from './features/home/dataStore.js'

const setAppHeight = () =>
  document.documentElement.style.setProperty('--app-h', window.innerHeight + 'px')
setAppHeight()
window.addEventListener('resize', setAppHeight)
window.addEventListener('orientationchange', setAppHeight)

const hideSplash = () => { SplashScreen.hide().catch(() => {}) }

// Safety net: the launch logo can never stay forever, even if something goes wrong
setTimeout(hideSplash, 12000)

async function start() {
  initTransactions() // runs in the background, nothing waits for it before drawing
  const { default: App } = await import('./App.jsx')
  createRoot(document.getElementById('root')).render(
    <StrictMode>
      <AuthProvider>
        <Gate>
          <App />
        </Gate>
      </AuthProvider>
    </StrictMode>,
  )
}

start().catch((e) => {
  hideSplash()
  setTimeout(() => { throw e }) // shows on the red error screen
})