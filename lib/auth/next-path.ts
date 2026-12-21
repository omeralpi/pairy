/**
 * Where to go after signing in, from `?next=`. The value is resolved the way
 * the router will resolve it (the URL parser drops tabs and newlines and reads
 * "\" as "/", so "/\t/evil.example" becomes "//evil.example"), and only a page
 * on `origin` is accepted. Returns the path, search and hash, never a full URL,
 * and never one starting "//": dot segments are resolved after the origin is
 * read, so "/.//evil.example" has this origin but the path "//evil.example",
 * which the router would load as another site.
 */
export function safeNextPath(value: string | null, origin: string): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value, origin);
  } catch {
    return null;
  }
  const path = url.pathname + url.search + url.hash;
  return url.origin === origin && !path.startsWith("//") ? path : null;
}
