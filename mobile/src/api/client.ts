import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import * as SecureStore from 'expo-secure-store';
import type { AppSessionDto } from './dto';

/*
 * API client of the app (A2): device session of the backend (B3a) – access token `gha1.` (15 min) in memory, refresh token `ghr1.` in the
 * Android Keystore (expo-secure-store). One refresh at a time; a 401 `invalid_token` refreshes once and retries, `session_revoked` signs the
 * phone out (the app then says this phone gets no alarms). Base URL: EXPO_PUBLIC_API_URL at build time; without it the app runs on sample data only.
 */

export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? '').replace(/\/+$/, '');
export const apiConfigured = API_URL.length > 0;

const KEY_INSTALL = 'gh.installId';
const KEY_REFRESH = 'gh.refreshToken';
const KEY_DEVICE = 'gh.deviceId';
const APP_ID = Constants.expoConfig?.android?.package ?? 'com.glucarehub.app';
const APP_VERSION = Constants.expoConfig?.version ?? '0.0.0';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type Listener = () => void;
const lostListeners = new Set<Listener>();
/** called when the server says this phone is signed out (refresh reuse, revoked in the panel, account deleted) */
export function onSessionLost(fn: Listener): () => void {
  lostListeners.add(fn);
  return () => lostListeners.delete(fn);
}

let access: { token: string; expiresAt: number } | null = null;
let refreshing: Promise<void> | null = null;

async function installId(): Promise<string> {
  const existing = await SecureStore.getItemAsync(KEY_INSTALL);
  if (existing) return existing;
  const id = Crypto.randomUUID();
  await SecureStore.setItemAsync(KEY_INSTALL, id);
  return id;
}

async function keep(s: AppSessionDto): Promise<void> {
  access = { token: s.accessToken, expiresAt: Date.parse(s.accessExpiresAt) };
  await SecureStore.setItemAsync(KEY_REFRESH, s.refreshToken);
  await SecureStore.setItemAsync(KEY_DEVICE, s.deviceId);
}

async function forget(): Promise<void> {
  access = null;
  await SecureStore.deleteItemAsync(KEY_REFRESH);
  await SecureStore.deleteItemAsync(KEY_DEVICE);
}

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return {
    accept: 'application/json',
    'x-app-platform': Platform.OS,
    'x-app-version': APP_VERSION,
    ...extra,
  };
}

async function send(method: string, path: string, body: unknown, token: string | null): Promise<Response> {
  if (!apiConfigured) throw new ApiError(0, 'not_configured', 'No server configured');
  try {
    return await fetch(`${API_URL}${path}`, {
      method,
      headers: headers({ ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new ApiError(0, 'network', (e as Error).message || 'Network error');
  }
}

async function parse<T>(res: Response): Promise<T> {
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : undefined;
  if (!res.ok) {
    const p = (json ?? {}) as { code?: string; detail?: string; title?: string };
    throw new ApiError(res.status, p.code ?? `http_${res.status}`, p.detail ?? p.title ?? `HTTP ${res.status}`);
  }
  return json as T;
}

/** POST /v1/app/auth/login: the phone gets its own session (B3a) */
export async function login(email: string, password: string): Promise<AppSessionDto> {
  const device = {
    installId: await installId(),
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
    appId: APP_ID,
    appVersion: APP_VERSION,
    osVersion: String(Device.osVersion ?? Platform.Version),
    label: (Device.deviceName ?? Device.modelName ?? undefined)?.slice(0, 80),
  };
  const s = await parse<AppSessionDto>(await send('POST', '/v1/app/auth/login', { email, password, device }, null));
  await keep(s);
  return s;
}

/** one refresh at a time: two screens asking at once share the same request (the server would see the old token twice otherwise) */
async function refresh(): Promise<void> {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const token = await SecureStore.getItemAsync(KEY_REFRESH);
    if (!token) throw new ApiError(401, 'session_revoked', 'Not signed in');
    try {
      await keep(await parse<AppSessionDto>(await send('POST', '/v1/app/auth/refresh', { refreshToken: token }, null)));
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'session_revoked' || e.code === 'invalid_token')) {
        await forget();
        lostListeners.forEach((fn) => fn());
      }
      throw e;
    }
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** a saved session from an earlier start: true when the phone is still signed in */
export async function restore(): Promise<boolean> {
  if (!apiConfigured) return false;
  if (!(await SecureStore.getItemAsync(KEY_REFRESH))) return false;
  try {
    await refresh();
    return true;
  } catch (e) {
    // no network at start: keep the saved session, the screens show "server unreachable" and try again
    return e instanceof ApiError && e.code === 'network';
  }
}

/** authenticated request; refreshes the access token when it is about to expire or the server says it expired */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!access || access.expiresAt - Date.now() < 60_000) await refresh();
  let res = await send(method, path, body, access?.token ?? null);
  if (res.status === 401) {
    const p = (await res.clone().json().catch(() => ({}))) as { code?: string };
    if (p.code === 'session_revoked') {
      await forget();
      lostListeners.forEach((fn) => fn());
    } else {
      await refresh();
      res = await send(method, path, body, access?.token ?? null);
    }
  }
  return parse<T>(res);
}

/** POST /v1/app/auth/logout (only this phone); the local session is dropped even when the server is unreachable */
export async function logout(): Promise<void> {
  try {
    if (access) await send('POST', '/v1/app/auth/logout', undefined, access.token);
  } finally {
    await forget();
  }
}
