export type RouteName = 'home' | 'vendors' | 'vendor' | 'model' | 'timeline' | 'leaderboard' | 'workshop';

export type Route =
  | { name: 'home' }
  | { name: 'vendors' }
  | { name: 'vendor'; slug: string }
  | { name: 'model'; slug: string }
  | { name: 'timeline' }
  | { name: 'leaderboard' }
  | { name: 'workshop' };

export function routeHref(route: Route): string {
  const params = new URLSearchParams();
  params.set('page', route.name);
  if (route.name === 'vendor' || route.name === 'model') {
    params.set('slug', route.slug);
  }
  return `?${params.toString()}`;
}

export function parseRoute(search: string): Route {
  const params = new URLSearchParams(search);
  const page = params.get('page') ?? 'home';
  const slug = params.get('slug') ?? '';
  switch (page) {
    case 'vendors':
      return { name: 'vendors' };
    case 'vendor':
      return slug ? { name: 'vendor', slug } : { name: 'vendors' };
    case 'model':
      return slug ? { name: 'model', slug } : { name: 'home' };
    case 'timeline':
      return { name: 'timeline' };
    case 'leaderboard':
      return { name: 'leaderboard' };
    case 'workshop':
      return { name: 'workshop' };
    default:
      return { name: 'home' };
  }
}
