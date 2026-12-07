import supabase from './supabase';

export class ApiRequestError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function authHeaders(): Promise<Record<string, string>> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  orgId?: string | null;
}

/** طلب موحّد لمسارات API مع توكن الجلسة ومعرّف الشركة. */
export async function api<T>(path: string, opts: ApiOptions = {}): Promise<T> {
  const headers: Record<string, string> = { ...(await authHeaders()) };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  let url = path;
  if (opts.orgId) {
    url += (path.includes('?') ? '&' : '?') + 'organization_id=' + encodeURIComponent(opts.orgId);
  }
  const res = await fetch(url, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  let payload: unknown = {};
  try {
    payload = await res.json();
  } catch {
    payload = {};
  }
  if (!res.ok) {
    const message = (payload as { error?: string })?.error || `فشل الطلب (${res.status})`;
    throw new ApiRequestError(res.status, message);
  }
  return payload as T;
}

export default api;
