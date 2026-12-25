export const API_URL =
  import.meta.env.VITE_API_URL || "http://localhost:8000";

const API_KEY = (import.meta.env.VITE_LUNA_API_KEY || "").trim();

export async function apiRequest(path, options = {}) {
  const authHeaders = API_KEY ? { "X-LUNA-API-KEY": API_KEY } : {};
  const hasBody = options.body !== undefined && options.body !== null;
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: {
      ...(hasBody ? { "Content-Type": "application/json" } : {}),
      ...authHeaders,
      ...(options.headers || {}),
    },
  });

  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json")
    ? await response.json()
    : await response.text();

  if (!response.ok) {
    const detail =
      typeof payload === "object" && payload !== null
        ? payload.detail || payload.message || JSON.stringify(payload)
        : String(payload);
    throw new Error(detail || `HTTP ${response.status}`);
  }

  return payload;
}
