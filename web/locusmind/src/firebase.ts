import { getApp, getApps, initializeApp } from "firebase/app";
import {
  GithubAuthProvider,
  getAuth,
  reauthenticateWithPopup,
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

export async function signOutFromFirebase(): Promise<void> {
  if (!auth) {
    throw new Error("Firebase is not configured.");
  }

  await signOut(auth);
}
