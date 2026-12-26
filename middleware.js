import { NextResponse } from 'next/server';
import { jwtVerify } from 'jose';
import { COOKIE_NAME } from '@/lib/auth';

const PUBLIC_PATHS = ['/login', '/api/auth/login'];

export async function middleware(req) {
  const { pathname } = req.nextUrl;

  // This exact GET route checks its own separate, read-only HQ credential.
  if (pathname === '/api/hq-reflections' && req.method === 'GET') return NextResponse.next();
  // Independent bounded Control Block projection; handler verifies a scoped HQ or direct Tello read credential and explicit private view.
  if (pathname === '/api/hq-control-read' && req.method === 'GET') return NextResponse.next();
  // Exact bounded action route checks its own separately scoped HQ action key.
  if (pathname === '/api/hq-control-action' && req.method === 'POST') return NextResponse.next();
  // Narrow profile-field action endpoint verifies its own distinct scoped key.
  if (pathname === '/api/hq-control-profile-action' && req.method === 'POST') return NextResponse.next();
  // Exact model-only service route; the handler independently checks its scoped secret.
  if (pathname === '/api/tello-claude' && ['GET', 'POST'].includes(req.method)) return NextResponse.next();

  if (PUBLIC_PATHS.some((p) => pathname.startsWith(p)) || pathname.startsWith('/_next')) {
    return NextResponse.next();
  }

  const token = req.cookies.get(COOKIE_NAME)?.value;
  let valid = false;

  if (token) {
    try {
      const secret = new TextEncoder().encode(process.env.AUTH_SECRET);
      await jwtVerify(token, secret);
      valid = true;
    } catch {
      valid = false;
    }
  }

  if (!valid) {
    if (pathname.startsWith('/api')) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }
    const loginUrl = new URL('/login', req.url);
    loginUrl.searchParams.set('next', pathname);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};

