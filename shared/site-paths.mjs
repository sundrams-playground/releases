/** One base-path contract for browser navigation, static rendering and builds. */
export function normalizeBase(value = '/') {
  const base = String(value || '/').trim();
  if (!base.startsWith('/') || base.includes('//') || /[\\?#]/.test(base) || base.split('/').some(segment => segment === '.' || segment === '..')) {
    throw new Error('SITE_BASE_PATH must be a pathname such as / or /releases/.');
  }
  return base.endsWith('/') ? base : `${base}/`;
}

export function sitePath(route, base = '/') {
  if (!route.startsWith('/') || route.startsWith('//')) throw new Error('Page routes must start with one slash.');
  return `${normalizeBase(base)}${route.slice(1)}`;
}

export function appPath(pathname, base = '/') {
  const prefix = normalizeBase(base);
  if (prefix === '/') return pathname;
  if (pathname === prefix.slice(0, -1)) return '/';
  if (!pathname.startsWith(prefix)) return '/404';
  return `/${pathname.slice(prefix.length)}`;
}
