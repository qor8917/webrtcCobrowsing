// Address-bar input → URL. Only http(s) is ever navigated; everything else becomes a Google search.
export function toUrl(input) {
  const s = input.trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (!/\s/.test(s) && s.includes('.') && !/^[a-z][a-z0-9+.-]*:/i.test(s)) return 'https://' + s;
  return 'https://www.google.com/search?q=' + encodeURIComponent(s);
}
