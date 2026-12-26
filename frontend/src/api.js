export const apiOrigin = (import.meta.env.VITE_API_ORIGIN || '').replace(/\/+$/, '');

export async function request(path, { token, method = 'GET', body, signal } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const response = await fetch(`${apiOrigin}/api${path}`, { method, body, headers, signal });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const error = new Error(data?.error || 'The feed service is unavailable. Please try again.');
    error.status = response.status;
    throw error;
  }
  return data;
}
