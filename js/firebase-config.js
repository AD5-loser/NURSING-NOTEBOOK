/* Firebase Web SDK initialization using firebase-applet-config.json */
import { initializeApp, getApps } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
import { getAuth, GoogleAuthProvider } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import { getFirestore } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';

export const AUTHORIZED_ADMIN_EMAIL = 'tukitaki2025@gmail.com';

let _instancePromise = null;

export async function getFirebase() {
  if (_instancePromise) return _instancePromise;
  _instancePromise = (async () => {
    const configUrl = new URL('../firebase-applet-config.json', import.meta.url);
    const res = await fetch(configUrl, { cache: 'no-store' });
    if (!res.ok) throw new Error('Could not load firebase-applet-config.json');
    const config = await res.json();
    const app = getApps().length ? getApps()[0] : initializeApp(config);
    const db = getFirestore(app, config.firestoreDatabaseId);
    const auth = getAuth(app);
    const googleProvider = new GoogleAuthProvider();
    googleProvider.setCustomParameters({ prompt: 'select_account' });
    return { app, db, auth, config, googleProvider };
  })();
  return _instancePromise;
}

export function isAuthorizedAdmin(user) {
  return Boolean(
    user &&
      user.emailVerified === true &&
      typeof user.email === 'string' &&
      user.email.toLowerCase() === AUTHORIZED_ADMIN_EMAIL.toLowerCase()
  );
}
