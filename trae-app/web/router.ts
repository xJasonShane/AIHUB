export type RouteName = 'home' | 'vendors' | 'vendor' | 'model' | 'timeline' | 'leaderboard';

export type Route =
  | { name: 'home' }
  | { name: 'vendors' }
  | { name: 'vendor'; slug: string }
  | { name: 'model'; slug: string }
  | { name: 'timeline' }
  | { name: 'leaderboard'; category?: string };

export function routeHref(route: Route): string {
  const params = new URLSearchParams();
  params.set('page', route.name);
  if (route.name === 'vendor' || route.name === 'model') {
    params.set('slug', route.slug);
  }
  if (route.name === 'leaderboard' && route.category) {
    params.set('category', route.category);
  }
  return `?${params.toString()}`;
}

export function parseRoute(search: string): Route {
  const params = new URLSearchParams(search);
  const page = params.get('page') ?? 'home';
  const slug = params.get('slug') ?? '';
  const category = params.get('category') ?? '';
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
      return category ? { name: 'leaderboard', category } : { name: 'leaderboard' };
    default:
      return { name: 'home' };
  }
}
