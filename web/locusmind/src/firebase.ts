import { getApp, getApps, initializeApp } from "firebase/app";
import {
  GithubAuthProvider,
  getAuth,
  getRedirectResult,
  reauthenticateWithPopup,
  reauthenticateWithRedirect,
  signInWithPopup,
  signOut,
  type User,
  type UserCredential,
} from "firebase/auth";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

export const isFirebaseConfigured = Object.values(firebaseConfig).every(
  (value) => typeof value === "string" && value.length > 0,
);

const app = isFirebaseConfigured
  ? getApps().length > 0
    ? getApp()
    : initializeApp(firebaseConfig)
  : null;

export const auth = app ? getAuth(app) : null;

const reconnectRedirectKey = "locusmind.github-reconnect-redirect";

function githubRepositoryProvider(): GithubAuthProvider {
  const provider = new GithubAuthProvider();
  provider.addScope("repo");
  return provider;
}

function githubSession(result: UserCredential): { userId: string; token: string } {
  const token = GithubAuthProvider.credentialFromResult(result)?.accessToken;
  if (!token) throw new Error("GitHub did not provide an access token. Reconnect GitHub to continue.");
  return { userId: result.user.uid, token };
}

export async function signInWithGithub(): Promise<{ userId: string; token: string }> {
  if (!auth) {
    throw new Error("Firebase is not configured.");
  }

  return githubSession(await signInWithPopup(auth, githubRepositoryProvider()));
}

export async function reconnectGithub(user: User): Promise<{ userId: string; token: string }> {
  if (!auth || auth.currentUser?.uid !== user.uid) {
    throw new Error("The signed-in account changed. Please sign in again.");
  }
  const session = githubSession(await reauthenticateWithPopup(user, githubRepositoryProvider()));
  if (session.userId !== user.uid || auth.currentUser?.uid !== user.uid) {
    throw new Error("GitHub authorization was not completed for the signed-in account.");
  }
  return session;
}

let initialGithubSession: Promise<{ userId: string; token: string } | null> | undefined;

export function restoreGithubSession(): Promise<{ userId: string; token: string } | null> {
  if (!initialGithubSession) initialGithubSession = restoreGithubSessionOnce();
  return initialGithubSession;
}

async function restoreGithubSessionOnce(): Promise<{ userId: string; token: string } | null> {
  if (!auth) return null;

  const sameOrigin = window.location.protocol === "https:" && window.location.host === firebaseConfig.authDomain;
  const expectedUserId = sessionStorage.getItem(reconnectRedirectKey);
  if (expectedUserId) {
    let result: UserCredential | null;
    try {
      result = await getRedirectResult(auth);
    } finally {
      sessionStorage.removeItem(reconnectRedirectKey);
    }
    await auth.authStateReady();
    if (result) {
      const session = githubSession(result);
      if (session.userId !== expectedUserId || auth.currentUser?.uid !== expectedUserId) {
        throw new Error("GitHub authorization was not completed for the signed-in account.");
      }
      return session;
    }
    if (auth.currentUser?.uid !== expectedUserId) {
      throw new Error("The signed-in account changed. Please sign in again.");
    }
    if (sameOrigin) throw new Error("GitHub authorization did not complete. Reconnect GitHub to continue.");
  } else {
    await auth.authStateReady();
  }

  const user = auth.currentUser;
  if (!user) return null;
  if (sameOrigin) {
    sessionStorage.setItem(reconnectRedirectKey, user.uid);
    try {
      await reauthenticateWithRedirect(user, githubRepositoryProvider());
    } catch (error) {
      sessionStorage.removeItem(reconnectRedirectKey);
      throw error;
    }
    throw new Error("GitHub authorization did not complete. Reconnect GitHub to continue.");
  }
  try {
    return await reconnectGithub(user);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "auth/popup-blocked") {
      throw new Error("Your GitHub authorization popup was blocked. Select Reconnect GitHub to continue.");
    }
    throw error;
  }
}

export async function signOutFromFirebase(): Promise<void> {
  if (!auth) {
    throw new Error("Firebase is not configured.");
  }

  await signOut(auth);
}
