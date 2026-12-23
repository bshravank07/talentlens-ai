// TalentLens AI — API Client & Session Helpers

const TOKEN_STORAGE_KEY = 'talentlens_auth_token';

export function getStoredToken() {
  try { return sessionStorage.getItem(TOKEN_STORAGE_KEY) || ''; } catch { return ''; }
}

export function setStoredToken(token) {
  try {
    if (token) sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
    else sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {}
}

export async function apiRequest(endpoint, options = {}) {
  const { method = 'GET', body = null, isFormData = false } = options;
  const headers = {};
  const token = getStoredToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (body && !isFormData) headers['Content-Type'] = 'application/json';

  const res = await fetch(`/api${endpoint}`, {
    method,
    headers,
    credentials: 'include',
    body: body ? (isFormData ? body : JSON.stringify(body)) : undefined,
  });

  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : {}; } catch {
    // Handle HTML gateway errors cleanly (e.g. Apache/cPanel 504 Gateway Timeout or 413 Request Entity Too Large)
    const fallbackCode = res.status === 504 ? 'UPSTREAM_TIMEOUT' : (res.status === 413 ? 'FILE_TOO_LARGE' : (res.status === 429 ? 'RATE_LIMIT_EXCEEDED' : 'SERVER_ERROR'));
    const fallbackMsg = res.status === 504
      ? 'The server timed out (HTTP 504) while processing this batch. Split your resumes into smaller batches (5–10 files) and try again.'
      : (res.status === 413
        ? 'The upload payload exceeded the server size limit (HTTP 413). Upload smaller files or split into smaller batches.'
        : `Server returned HTTP ${res.status}`);
    data = { code: fallbackCode, message: fallbackMsg, error: fallbackMsg };
  }

  if (!res.ok) {
    const err = new Error(data?.message || data?.error || `Request failed (HTTP ${res.status})`);
    err.status = res.status;
    err.code = data?.code || (res.status === 504 ? 'UPSTREAM_TIMEOUT' : (res.status === 429 ? 'RATE_LIMIT_EXCEEDED' : (res.status === 413 ? 'FILE_TOO_LARGE' : 'REQUEST_FAILED')));
    err.data = data;
    throw err;
  }
  return data;
}

export async function downloadAuthenticatedFile(endpoint, fallbackFilename = 'download') {
  const headers = {};
  const token = getStoredToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`/api${endpoint}`, {
    method: 'GET',
    headers,
    credentials: 'include',
  });
  if (!res.ok) {
    let msg = `Download failed (HTTP ${res.status})`;
    try { const d = await res.json(); if (d.error) msg = d.error; } catch {}
    throw new Error(msg);
  }
  const blob = await res.blob();
  const disp = res.headers.get('Content-Disposition') || '';
  const match = disp.match(/filename="?([^"]+)"?/i);
  const filename = match ? match[1] : fallbackFilename;

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
