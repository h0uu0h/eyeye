import { apiForChild, type PageMeta } from "./childScope";
import type { ChildProfile } from "./FamilyPages";

// Read the complete collection with an explicit child identity on every page.
export async function loadChildCollection<T extends { id: number }>(childId: number, path: string, key: string, signal: AbortSignal) {
  const items: T[] = [];
  let page = 1, pages = 1;
  do {
    const result = await apiForChild<Record<string, unknown> & { pagination: PageMeta }>(childId, `${path}?page=${page}&page_size=50`, { signal });
    items.push(...result[key] as T[]);
    pages = result.pagination.total_pages;
    page += 1;
  } while (page <= pages);
  return [...new Map(items.map(item => [item.id, item])).values()];
}

export async function loadDoctorCollection<T extends { id: number }>(children: ChildProfile[], path: string, key: string, signal: AbortSignal) {
  // Bound concurrency when the roster grows; a failed child must not look empty.
  const result: (T & { child_id: number })[] = [];
  for (let index = 0; index < children.length; index += 4) {
    const batch = await Promise.all(children.slice(index, index + 4).map(async child => {
      const items = await loadChildCollection<T>(child.id, path, key, signal);
      return items.map(item => ({ ...item, child_id: child.id }));
    }));
    result.push(...batch.flat());
  }
  return result;
}
