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
  let res: Response;
  try {
    res = await fetch(url, {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(45_000) : undefined,
    });
  } catch {
    throw new ApiRequestError(0, 'تعذّر الوصول إلى الخادم. تحقق من اتصالك ثم أعد المحاولة.');
  }
  let payload: unknown = {};
  try {
    payload = await res.json();
  } catch {
    payload = {};
  }
  if (!res.ok) {
    const body = payload as { error?: string; request_id?: string };
    const fallback = res.status >= 500
      ? 'الخدمة غير متاحة مؤقتاً. أعد المحاولة بعد قليل.'
      : `فشل الطلب (${res.status})`;
    let message = body?.error || fallback;
    if (body?.request_id) message += ` (رقم التتبع: ${body.request_id})`;
    throw new ApiRequestError(res.status, message);
  }
  return payload as T;
}

export default api;
