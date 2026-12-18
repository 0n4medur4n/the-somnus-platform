import { type ReactNode, useCallback, useEffect, useState } from "react";
import { ApiRequestError } from "../lib/api.js";
import { edge } from "../lib/edge.js";
import { checkMiSuenoOwner, wipeMiSuenoDevice } from "../mi-sueno/entry.js";
import { AuthContext, type AuthState } from "./AuthContext.js";
import { firebaseSignOut } from "./firebase-auth.js";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: "loading" });

  const refresh = useCallback(async () => {
    try {
      const me = await edge.getMe();
      setState({ status: "authenticated", me });
      // Mi Sueño data left by another person on this device is wiped. Not
      // awaited, and it never rejects; a device without Mi Sueño data (every
      // device today) is only looked at, never written.
      try {
        void checkMiSuenoOwner(me.user.id).catch(() => undefined);
      } catch {
        /* never let Mi Sueño touch sign-in */
      }
    } catch (error) {
      if (error instanceof ApiRequestError && error.status === 404) {
        setState({ status: "needs-registration" });
      } else {
        setState({ status: "unauthenticated" });
      }
    }
  }, []);

  const logout = useCallback(async () => {
    // Best-effort on both sides; either being already gone is not an error.
    try {
      await edge.logout();
    } catch {
      /* session already cleared */
    }
    try {
      await firebaseSignOut();
    } catch {
      /* firebase already signed out */
    }
    // Sign-out wipes Mi Sueño's device copy (ADR 0036 §1). Bounded: it
    // resolves within MI_SUENO_WIPE_WAIT_MS even if another tab holds the
    // database, and it never rejects; the try is for the impossible case.
    try {
      await wipeMiSuenoDevice();
    } catch {
      /* never let Mi Sueño break sign-out */
    }
    setState({ status: "unauthenticated" });
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return <AuthContext.Provider value={{ state, refresh, logout }}>{children}</AuthContext.Provider>;
}
