import { KindeProvider, useKindeAuth } from "@kinde-oss/kinde-auth-react";
import { setAuthTokenGetter } from "@workspace/api-client-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { installAuthenticatedFetch } from "./api";
import { setAccessTokenGetter } from "./auth-token";

const rawDomain = import.meta.env.VITE_KINDE_DOMAIN as string | undefined;
const clientId = import.meta.env.VITE_KINDE_CLIENT_ID as string | undefined;
const audience = (import.meta.env.VITE_KINDE_AUDIENCE as string | undefined) || undefined;
const useInsecureForRefreshToken =
  (import.meta.env.VITE_KINDE_USE_INSECURE_REFRESH_TOKEN as string | undefined) !== "false";

/** `""` when served from the root, `/sub` for a sub-path deployment. */
const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

function normalizeDomain(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  return trimmed.startsWith("http") ? trimmed : `https://${trimmed}`;
}

const domain = rawDomain ? normalizeDomain(rawDomain) : undefined;

const origin = typeof window !== "undefined" ? window.location.origin : "";
const redirectUri =
  (import.meta.env.VITE_KINDE_REDIRECT_URI as string | undefined) ||
  `${origin}${basePath}/auth/callback`;
const logoutUri = `${origin}${basePath}/`;

// Install the authenticated `fetch` patch at module load, not in an effect, so
// the first data queries (which can run before the provider's effect) already
// attach the bearer token.
if (typeof window !== "undefined") installAuthenticatedFetch();

export type AuthUser = {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  imageUrl: string | null;
  fullName: string | null;
  emailAddresses: Array<{ emailAddress: string }>;
};

type KindeUser = ReturnType<typeof useKindeAuth>["user"];
type SignInOptions = Parameters<ReturnType<typeof useKindeAuth>["login"]>[0];

export function mapKindeUser(user: KindeUser): AuthUser | null {
  if (!user) return null;
  const fullName = [user.givenName, user.familyName].filter(Boolean).join(" ");
  return {
    id: user.id,
    email: user.email ?? null,
    firstName: user.givenName ?? null,
    lastName: user.familyName ?? null,
    imageUrl: user.picture ?? null,
    fullName: fullName || user.email || null,
    emailAddresses: user.email ? [{ emailAddress: user.email }] : [],
  };
}

type AuthContextValue = {
  user: AuthUser | null;
  loading: boolean;
  isAuthenticated: boolean;
  error: string | undefined;
  signIn: (options?: SignInOptions) => Promise<void>;
  signUp: (options?: SignInOptions) => Promise<void>;
  signOut: () => Promise<void>;
  fetchUser: () => Promise<void>;
  getAccessToken: () => Promise<string | null>;
  openAccountPortal: () => Promise<void>;
};

const authContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(authContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

/**
 * Bridges the Kinde React SDK into the app's existing `useAuth()` shape so
 * pages did not need to be rewritten for the provider migration.
 */
function KindeSessionBridge({ children }: { children: ReactNode }) {
  const kinde = useKindeAuth();
  const kindeRef = useRef(kinde);
  kindeRef.current = kinde;

  const getAccessToken = useCallback(async () => {
    // Requests can fire before Kinde finishes restoring the session from its
    // refresh token. Wait for that check (bounded) so the first API calls are
    // authenticated instead of returning 401.
    for (let attempt = 0; attempt < 50 && kindeRef.current.isLoading; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    try {
      return (await kindeRef.current.getToken()) ?? null;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    // Raw `fetch("/api/...")` callers use the patched fetch; generated
    // `@workspace/api-client-react` callers use the token getter.
    setAccessTokenGetter(getAccessToken);
    setAuthTokenGetter(getAccessToken);

    return () => {
      setAccessTokenGetter(null);
      setAuthTokenGetter(null);
    };
  }, [getAccessToken]);

  const signIn = useCallback(async (options?: SignInOptions) => {
    await kindeRef.current.login(options);
  }, []);

  const signUp = useCallback(async (options?: SignInOptions) => {
    await kindeRef.current.register(options);
  }, []);

  const signOut = useCallback(async () => {
    await kindeRef.current.logout();
  }, []);

  const fetchUser = useCallback(async () => {
    // Kinde keeps the profile in sync via its own session manager; this is a
    // no-op kept for API compatibility with the previous auth provider.
  }, []);

  const openAccountPortal = useCallback(async () => {
    const { url } = await kindeRef.current.generatePortalUrl({ returnUrl: redirectUri });
    window.open(url.toString(), "_blank", "noopener,noreferrer");
  }, []);

  const user = useMemo(() => mapKindeUser(kinde.user), [kinde.user]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading: kinde.isLoading,
      isAuthenticated: kinde.isAuthenticated,
      error: kinde.error,
      signIn,
      signUp,
      signOut,
      fetchUser,
      getAccessToken,
      openAccountPortal,
    }),
    [
      user,
      kinde.isLoading,
      kinde.isAuthenticated,
      kinde.error,
      signIn,
      signUp,
      signOut,
      fetchUser,
      getAccessToken,
      openAccountPortal,
    ],
  );

  return <authContext.Provider value={value}>{children}</authContext.Provider>;
}

function AuthConfigError() {
  return (
    <div className="min-h-screen bg-background flex items-center justify-center px-4">
      <div className="max-w-md rounded-2xl border border-rose-500/20 bg-rose-500/5 p-6 text-sm text-rose-300">
        <h1 className="mb-2 font-semibold text-rose-200">Authentication is not configured</h1>
        <p className="leading-relaxed">
          Set <code>VITE_KINDE_DOMAIN</code> and <code>VITE_KINDE_CLIENT_ID</code> before building
          the frontend. See <code>.env.example</code> for the required values.
        </p>
      </div>
    </div>
  );
}

export function AuthProvider({ children }: { children: ReactNode }) {
  if (!domain || !clientId) return <AuthConfigError />;

  return (
    <KindeProvider
      domain={domain}
      clientId={clientId}
      redirectUri={redirectUri}
      logoutUri={logoutUri}
      audience={audience}
      scope="openid profile email offline"
      useInsecureForRefreshToken={useInsecureForRefreshToken}
      forceChildrenRender
    >
      <KindeSessionBridge>{children}</KindeSessionBridge>
    </KindeProvider>
  );
}
