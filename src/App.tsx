import React, { useEffect, useState } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import {
  ArrowRight,
  Database,
  Link2,
  MessageCircle,
  Share2,
} from 'lucide-react';
import { Dashboard } from './components/Dashboard';
import { ErrorBoundary } from './components/ErrorBoundary';
import { RedirectLandingPage } from './components/RedirectLandingPage';
import { UsadoFacilLogo } from './components/UsadoFacilLogo';
import { auth, db, signInWithGoogle } from './lib/firebase';
import { isValidSlugFormat } from './lib/phoneAndMeta';
import { PublicLink } from './types';

const FALLBACK_HOME_SLUGS = ['uf', 'zap', 'vip', 'oi', 'planeta-multimarcas'];
const ROOT_CACHE_KEY = 'usado_facil_root_link_v1';

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function readCachedRootLink(): PublicLink | null {
  try {
    const raw = localStorage.getItem(ROOT_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PublicLink;
    if (parsed && parsed.slug && parsed.destinationPhone && parsed.isActive) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writeCachedRootLink(link: PublicLink | null) {
  try {
    if (!link) {
      localStorage.removeItem(ROOT_CACHE_KEY);
      return;
    }
    const { createdAt: _c, updatedAt: _u, ...serializable } = link;
    localStorage.setItem(ROOT_CACHE_KEY, JSON.stringify(serializable));
  } catch {
    // Ignore storage errors
  }
}

function formatAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  const message = err instanceof Error ? err.message : '';
  if (code === 'auth/unauthorized-domain' || message.includes('unauthorized-domain')) {
    return `Domínio "${window.location.hostname}" não está autorizado no Firebase Authentication. Adicione-o em Authentication → Configurações → Domínios autorizados.`;
  }
  if (code === 'auth/popup-blocked' || message.includes('popup-blocked')) {
    return 'O navegador bloqueou a janela de login do Google. Libere os pop-ups para este site e tente novamente.';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'A janela de login do Google foi fechada antes de concluir. Tente novamente.';
  }
  return 'Não foi possível concluir o login com Google. Tente novamente.';
}

const ADMIN_PATHS = new Set(['admin', 'painel', 'dashboard', 'login']);

const RESERVED_PATHS = new Set([
  'admin',
  'painel',
  'dashboard',
  'login',
  'api',
  'assets',
  'src',
]);

type RouteKind = 'redirect' | 'admin' | 'root';

interface DetectedRoute {
  mode: RouteKind;
  slug: string | null;
  isPreview: boolean;
}

function detectRouteFromLocation(): DetectedRoute {
  const params = new URLSearchParams(window.location.search);
  const querySlug = params.get('r');
  const isPreview = params.get('preview') === '1';
  if (querySlug && querySlug.trim()) {
    return { mode: 'redirect', slug: querySlug.trim().toLowerCase(), isPreview };
  }
  const pathMatch = window.location.pathname.match(/^\/r\/([a-z0-9-]+)\/?$/i);
  if (pathMatch && pathMatch[1]) {
    return { mode: 'redirect', slug: pathMatch[1].toLowerCase(), isPreview };
  }
  const cleanPath = window.location.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
  if (ADMIN_PATHS.has(cleanPath)) {
    return { mode: 'admin', slug: null, isPreview: false };
  }
  if (
    cleanPath &&
    !cleanPath.includes('/') &&
    !cleanPath.includes('.') &&
    !RESERVED_PATHS.has(cleanPath) &&
    /^[a-z0-9-]{2,64}$/.test(cleanPath)
  ) {
    return { mode: 'redirect', slug: cleanPath, isPreview };
  }
  return { mode: 'root', slug: null, isPreview };
}

function AppContent() {
  const initialRoute = detectRouteFromLocation();
  const cachedRootLink = initialRoute.mode === 'root' ? readCachedRootLink() : null;

  const [routeMode, setRouteMode] = useState<RouteKind>(initialRoute.mode);
  const [activeRedirectSlug, setActiveRedirectSlug] = useState<string | null>(
    initialRoute.slug || cachedRootLink?.slug || null
  );
  const [resolvedInitialLink, setResolvedInitialLink] = useState<PublicLink | null>(
    cachedRootLink
  );
  const [isPreviewMode, setIsPreviewMode] = useState<boolean>(
    initialRoute.isPreview
  );
  const [resolvingRoot, setResolvingRoot] = useState<boolean>(
    initialRoute.mode === 'root' && !cachedRootLink
  );

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState('');

  useEffect(() => {
    const safetyTimer = setTimeout(() => {
      setAuthReady(true);
    }, 2500);
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      clearTimeout(safetyTimer);
      setUser(currentUser);
      setAuthReady(true);
    });
    return () => {
      clearTimeout(safetyTimer);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      const next = detectRouteFromLocation();
      const cached = next.mode === 'root' ? readCachedRootLink() : null;
      setRouteMode(next.mode);
      setActiveRedirectSlug(next.slug || cached?.slug || null);
      setResolvedInitialLink(cached);
      setIsPreviewMode(next.isPreview);
      setResolvingRoot(next.mode === 'root' && !cached);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // When visiting root '/', resolve the primary redirect link in parallel with timeout so it opens fast and reliably.
  useEffect(() => {
    if (routeMode !== 'root') {
      return;
    }

    let active = true;
    if (!readCachedRootLink()) {
      setResolvingRoot(true);
    }

    async function resolveRootRedirect() {
      try {
        const [homeRes, defaultRes] = await withTimeout(
          Promise.allSettled([
            getDoc(doc(db, 'siteConfig', 'home')),
            getDoc(doc(db, 'publicLinks', 'usado-facil')),
          ]),
          4500
        );
        if (!active) return;

        if (homeRes.status === 'fulfilled' && homeRes.value.exists()) {
          const configuredSlug = String(homeRes.value.data()?.primarySlug || '').toLowerCase();
          if (isValidSlugFormat(configuredSlug)) {
            if (
              configuredSlug === 'usado-facil' &&
              defaultRes.status === 'fulfilled' &&
              defaultRes.value.exists() &&
              defaultRes.value.data()?.isActive
            ) {
              const linkData = defaultRes.value.data() as PublicLink;
              writeCachedRootLink(linkData);
              setResolvedInitialLink(linkData);
              setActiveRedirectSlug(configuredSlug);
              setResolvingRoot(false);
              return;
            }

            const linkSnap = await withTimeout(
              getDoc(doc(db, 'publicLinks', configuredSlug)),
              4000
            );
            if (!active) return;
            if (linkSnap.exists() && linkSnap.data()?.isActive) {
              const linkData = linkSnap.data() as PublicLink;
              writeCachedRootLink(linkData);
              setResolvedInitialLink(linkData);
              setActiveRedirectSlug(configuredSlug);
              setResolvingRoot(false);
              return;
            }
          }
        }

        if (
          defaultRes.status === 'fulfilled' &&
          defaultRes.value.exists() &&
          defaultRes.value.data()?.isActive
        ) {
          const linkData = defaultRes.value.data() as PublicLink;
          writeCachedRootLink(linkData);
          setResolvedInitialLink(linkData);
          setActiveRedirectSlug('usado-facil');
          setResolvingRoot(false);
          return;
        }

        const fallbackResults = await withTimeout(
          Promise.allSettled(
            FALLBACK_HOME_SLUGS.map((candidateSlug) =>
              getDoc(doc(db, 'publicLinks', candidateSlug))
            )
          ),
          4000
        );
        if (!active) return;

        for (let i = 0; i < fallbackResults.length; i++) {
          const res = fallbackResults[i];
          if (res.status === 'fulfilled' && res.value.exists() && res.value.data()?.isActive) {
            const linkData = res.value.data() as PublicLink;
            writeCachedRootLink(linkData);
            setResolvedInitialLink(linkData);
            setActiveRedirectSlug(FALLBACK_HOME_SLUGS[i]);
            setResolvingRoot(false);
            return;
          }
        }

        writeCachedRootLink(null);
        setResolvedInitialLink(null);
        setActiveRedirectSlug(null);
      } catch {
        // Keep cached link if available; otherwise fall back cleanly rather than hanging
        if (active && !readCachedRootLink()) {
          setActiveRedirectSlug(null);
        }
      } finally {
        if (active) setResolvingRoot(false);
      }
    }

    void resolveRootRedirect();
    return () => {
      active = false;
    };
  }, [routeMode]);

  const handleOpenTestRedirect = (slug: string) => {
    const nextUrl = `/${encodeURIComponent(slug)}?preview=1`;
    window.history.pushState({}, '', nextUrl);
    setRouteMode('redirect');
    setResolvedInitialLink(null);
    setActiveRedirectSlug(slug);
    setIsPreviewMode(true);
    setResolvingRoot(false);
  };

  const handleNavigateToAdmin = () => {
    window.history.pushState({}, '', '/painel');
    setRouteMode('admin');
    setResolvedInitialLink(null);
    setActiveRedirectSlug(null);
    setIsPreviewMode(false);
    setResolvingRoot(false);
  };

  if (resolvingRoot) {
    return (
      <div className="min-h-screen bg-[#09090B] flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-[#121215] border border-amber-500/20 rounded-2xl p-8 space-y-4">
          <div className="h-16 w-28 rounded-xl bg-white/5 animate-pulse" />
          <div className="h-6 w-3/4 bg-white/5 rounded animate-pulse" />
          <div className="h-4 w-full bg-white/5 rounded animate-pulse" />
          <div className="h-11 w-full bg-white/5 rounded-lg animate-pulse" />
        </div>
      </div>
    );
  }

  // Public redirect route (either root '/' with primary link, or '/<slug>')
  if (activeRedirectSlug) {
    return (
      <RedirectLandingPage
        slug={activeRedirectSlug}
        initialLink={resolvedInitialLink}
        isPreview={isPreviewMode}
        onExitToDashboard={user ? handleNavigateToAdmin : undefined}
        onOpenAdminShortcut={handleNavigateToAdmin}
      />
    );
  }

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#09090B] flex items-center justify-center p-6">
        <div className="w-full max-w-sm bg-[#121215] border border-amber-500/20 rounded-xl p-6 space-y-3">
          <div className="h-6 w-32 bg-white/5 rounded animate-pulse" />
          <div className="h-4 w-full bg-white/5 rounded animate-pulse" />
          <div className="h-10 w-full bg-white/5 rounded-lg animate-pulse" />
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-[#09090B] bg-[radial-gradient(ellipse_at_top,rgba(245,158,11,0.14),transparent_55%)] text-zinc-100 flex flex-col">
        <header className="h-16 bg-[#0B0B0D]/90 backdrop-blur border-b border-white/10 px-6 lg:px-12 flex items-center justify-between gap-8">
          <span className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0">
            Usado Facil Leads
          </span>
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-zinc-400">
            <a href="#como-funciona" className="hover:text-amber-400 transition-colors whitespace-nowrap shrink-0">
              Como Funciona
            </a>
            <a href="#recursos" className="hover:text-amber-400 transition-colors whitespace-nowrap shrink-0">
              Recursos Meta Pixel
            </a>
          </nav>
          <button
            type="button"
            disabled={signingIn}
            onClick={async () => {
              setSigningIn(true);
              setAuthError('');
              try {
                await signInWithGoogle();
              } catch (err) {
                setAuthError(formatAuthError(err));
              } finally {
                setSigningIn(false);
              }
            }}
            className="px-4 py-2 bg-amber-500 text-neutral-950 text-xs font-bold rounded-lg hover:bg-amber-400 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
          >
            {signingIn ? 'Conectando...' : 'Entrar com Google'}
          </button>
        </header>

        <main className="flex-1 max-w-5xl w-full mx-auto px-6 py-16 lg:py-24 space-y-16">
          <section className="max-w-2xl space-y-6">
            <div className="inline-flex bg-black border border-amber-500/35 rounded-2xl p-2.5">
              <UsadoFacilLogo variant="hero" />
            </div>
            <p className="text-sm font-semibold text-amber-400">
              Classificados de Confiança · Paraíso do Tocantins
            </p>
            <h1 className="font-display text-4xl sm:text-5xl font-bold text-white tracking-tight leading-[1.1] text-balance">
              Registre cada número antes do WhatsApp e alimente o Meta Pixel
            </h1>
            <p className="text-base text-zinc-300 leading-relaxed max-w-xl">
              Crie links de redirecionamento personalizados para suas campanhas da Usado Fácil. Cada clique registra o número em formato E.164 e hash SHA-256 no banco de dados interno, dispara eventos do Meta Pixel e gera listas prontas para Públicos Personalizados e Conversions API.
            </p>

            <div className="pt-2 flex flex-wrap items-center gap-4">
              <button
                type="button"
                disabled={signingIn}
                onClick={async () => {
                  setSigningIn(true);
                  setAuthError('');
                  try {
                    await signInWithGoogle();
                  } catch (err) {
                    setAuthError(formatAuthError(err));
                  } finally {
                    setSigningIn(false);
                  }
                }}
                className="inline-flex items-center gap-2 px-6 py-3 bg-gradient-to-r from-amber-500 via-amber-400 to-yellow-500 text-neutral-950 text-sm font-bold rounded-lg hover:from-amber-400 hover:to-yellow-400 disabled:opacity-60 transition-colors whitespace-nowrap"
              >
                {signingIn ? 'Acessando painel...' : 'Acessar Painel com Google'}
                <ArrowRight className="w-4 h-4" />
              </button>
              {authError && (
                <p role="alert" className="text-xs font-medium text-red-400">
                  {authError}
                </p>
              )}
            </div>
          </section>

          <section
            id="como-funciona"
            className="grid grid-cols-1 md:grid-cols-3 gap-6 border-t border-white/10 pt-12"
          >
            <div className="bg-[#121215] border border-white/10 rounded-xl p-6 space-y-3">
              <div className="w-10 h-10 rounded-lg bg-amber-500/15 text-amber-400 flex items-center justify-center">
                <Link2 className="w-5 h-5" />
              </div>
              <h2 className="text-base font-bold text-white">
                01. Link de Redirecionamento
              </h2>
              <p className="text-sm text-zinc-400 leading-relaxed">
                Configure seu número de WhatsApp de destino, mensagem inicial, slug curto e ID do Meta Pixel por campanha.
              </p>
            </div>

            <div className="bg-[#121215] border border-white/10 rounded-xl p-6 space-y-3">
              <div className="w-10 h-10 rounded-lg bg-amber-500/15 text-amber-400 flex items-center justify-center">
                <Database className="w-5 h-5" />
              </div>
              <h2 className="text-base font-bold text-white">
                02. Registro Automático no Banco
              </h2>
              <p className="text-sm text-zinc-400 leading-relaxed">
                Em todo redirecionamento, o número é validado, salvo com UTMs e fbclid, e convertido em hash SHA-256.
              </p>
            </div>

            <div id="recursos" className="bg-[#121215] border border-white/10 rounded-xl p-6 space-y-3">
              <div className="w-10 h-10 rounded-lg bg-amber-500/15 text-amber-400 flex items-center justify-center">
                <Share2 className="w-5 h-5" />
              </div>
              <h2 className="text-base font-bold text-white">
                03. Meta Pixel &amp; Públicos
              </h2>
              <p className="text-sm text-zinc-400 leading-relaxed">
                Dispare o evento Lead com Advanced Matching na hora e exporte CSV ou JSON CAPI para Públicos Personalizados.
              </p>
            </div>
          </section>
        </main>

        <footer className="border-t border-white/10 bg-[#0B0B0D] py-5 px-6 lg:px-12 flex items-center justify-between text-xs text-zinc-500">
          <div className="flex items-center gap-2">
            <MessageCircle className="w-4 h-4 text-amber-400" />
            <span>Usado Facil Leads · Redirecionamento e Rastreamento WhatsApp</span>
          </div>
          <span>Banco de dados seguro por usuário</span>
        </footer>
      </div>
    );
  }

  return <Dashboard user={user} onTestLink={handleOpenTestRedirect} />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppContent />
    </ErrorBoundary>
  );
}
