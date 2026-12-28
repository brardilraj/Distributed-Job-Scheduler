import type { ApiError as ApiErrorBody } from "@job-scheduler/shared";

const TOKEN_KEY = "jobflow.token";

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (token: string) => localStorage.setItem(TOKEN_KEY, token),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "ApiError";
  }
}

let onSignedOut: () => void = () => {};
/** Called when the server no longer accepts the token. */
export function setSignedOutHandler(handler: () => void): void {
  onSignedOut = handler;
}

export async function api<T>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: object,
  signal?: AbortSignal
): Promise<T> {
  const token = tokenStore.get();
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      signal,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiError(0, "network", "Cannot reach the API. Is it running?");
  }
  if (response.status === 204) return undefined as T;

  const data: unknown = await response.json().catch(() => null);
  if (response.ok) return data as T;
  if (response.status === 401 && token) onSignedOut();
  const error = data as ApiErrorBody | null;
  const details = error?.details?.map((d) => `${d.field}: ${d.message}`).join(". ");
  // A proxy answers with its own page when the API is down.
  const fallback = response.status >= 500 ? "The API is not answering. Is it running?" : `Request failed (HTTP ${response.status})`;
  throw new ApiError(response.status, error?.error ?? "unknown", details || error?.message || fallback);
}
