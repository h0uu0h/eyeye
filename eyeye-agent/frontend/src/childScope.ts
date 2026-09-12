// Capture the selected child when sending a request; in-flight work stays with that child.
let selectedChild = 1;
export function getChildId() { return selectedChild; }
export function selectChild(id: number) {
  selectedChild = id;
  window.localStorage.setItem("eyeye-selected-child", String(id));
  window.dispatchEvent(new CustomEvent("eyeye-child-changed", { detail: id }));
}
export function scopedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  return fetchForChild(selectedChild, path, init);
}
export function fetchForChild(id: number, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("X-EyeEye-Child", String(id));
  return fetch(path, { ...init, headers });
}
export interface PageMeta { page: number; page_size: number; total: number; total_pages: number }
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  return apiForChild<T>(selectedChild, path, init);
}
export async function apiForChild<T>(id: number, path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set("Content-Type", "application/json");
  const response = await fetchForChild(id, path, { cache: "no-store", ...init, headers });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { detail?: unknown };
    throw new Error(typeof payload.detail === "string" ? payload.detail : `操作未完成（${response.status}），请检查填写内容后重试`);
  }
  return response.json() as Promise<T>;
}
