// Address-bar input → URL. A URL with a scheme (chrome://version, about:blank, https://…) is opened as typed,
// except file: (would show the container's own files: source, /proc/self/environ with its token) and
// javascript: (the customer is untrusted). Anything else that isn't a host becomes a Google search.
const BLOCKED = /^(file|javascript):/i;
const search = s => 'https://www.google.com/search?q=' + encodeURIComponent(s);
export function toUrl(input) {
  const s = input.trim();
  if (/\s/.test(s) || !s) return search(s);
  const hostPort = /^[^/:]+:\d+(\/|$)/.test(s); // naver.com:8080, localhost:3000: not a scheme
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !hostPort) return BLOCKED.test(s) ? search(s) : s;
  if (s.includes('.') || hostPort) return 'https://' + s;
  return search(s);
}
