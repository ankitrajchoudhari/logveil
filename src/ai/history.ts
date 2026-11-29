import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  addDoc,
  collection,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import type { Report } from './hybrid';
import { getFirebaseApp, IS_EXTENSION } from './firebase';

/** History needs a popup sign-in, which Chrome extension pages cannot show. */
export const historyAvailable = (): boolean => !IS_EXTENSION && getFirebaseApp() !== null;

export function watchUser(callback: (user: User | null) => void): () => void {
  const app = getFirebaseApp();
  if (!app || IS_EXTENSION) {
    callback(null);
    return () => {};
  }
  return onAuthStateChanged(getAuth(app), callback);
}

export async function signIn(): Promise<void> {
  const app = getFirebaseApp();
  if (!app) return;
  await signInWithPopup(getAuth(app), new GoogleAuthProvider());
}

export async function signOutUser(): Promise<void> {
  const app = getFirebaseApp();
  if (app) await signOut(getAuth(app));
}

export interface SavedReport {
  id: string;
  createdAt: Date | null;
  sourceName: string;
  report: Report;
  stats: { rawBytes: number; payloadBytes: number; hidden: number; lines: number };
  route: string;
}

/**
 * Saves the report exactly as the cloud returned it: with placeholders, never
 * with restored values. The raw log is never stored anywhere.
 */
export async function saveReport(
  user: User,
  entry: Omit<SavedReport, 'id' | 'createdAt'>,
): Promise<void> {
  const app = getFirebaseApp();
  if (!app) return;
  await addDoc(collection(getFirestore(app), 'users', user.uid, 'reports'), {
    ...entry,
    createdAt: serverTimestamp(),
  });
}

export async function listReports(user: User): Promise<SavedReport[]> {
  const app = getFirebaseApp();
  if (!app) return [];
  const snap = await getDocs(
    query(collection(getFirestore(app), 'users', user.uid, 'reports'), orderBy('createdAt', 'desc'), limit(20)),
  );
  return snap.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      createdAt: data.createdAt instanceof Timestamp ? data.createdAt.toDate() : null,
      sourceName: data.sourceName,
      report: data.report,
      stats: data.stats,
      route: data.route,
    } as SavedReport;
  });
}
