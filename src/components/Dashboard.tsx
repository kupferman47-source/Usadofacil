import React, { useEffect, useMemo, useState } from 'react';
import { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  Activity,
  BarChart3,
  Check,
  Copy,
  Database,
  ExternalLink,
  Link2,
  LogOut,
  Menu,
  MessageCircle,
  Pencil,
  Plus,
  Search,
  Settings,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType, signOutUser } from '../lib/firebase';
import {
  digitsOnly,
  formatPhoneDisplay,
  formatRecordDate,
  normalizePhoneDigits,
} from '../lib/phoneAndMeta';
import { PublicLink, RedirectRecord, UserSettings } from '../types';
import { LinkFormModal } from './LinkFormModal';
import { MetaPixelView } from './MetaPixelView';
import { UsadoFacilLogo } from './UsadoFacilLogo';

type NavTab = 'overview' | 'links' | 'records' | 'meta' | 'settings';

interface DashboardProps {
  user: User;
  onTestLink: (slug: string) => void;
}

const DEFAULT_WHATSAPP = '5566996809480';

const NAV_ITEMS: { id: NavTab; label: string; icon: React.FC<{ className?: string }> }[] = [
  { id: 'overview', label: 'Visão Geral', icon: BarChart3 },
  { id: 'links', label: 'Meus Links', icon: Link2 },
  { id: 'records', label: 'Números Capturados', icon: Database },
  { id: 'meta', label: 'Meta Pixel & CAPI', icon: Share2 },
  { id: 'settings', label: 'Configurações', icon: Settings },
];

export const Dashboard: React.FC<DashboardProps> = ({ user, onTestLink }) => {
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [links, setLinks] = useState<PublicLink[]>([]);
  const [records, setRecords] = useState<RedirectRecord[]>([]);
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [loadingData, setLoadingData] = useState(true);

  const [showLinkModal, setShowLinkModal] = useState(false);
  const [editingLink, setEditingLink] = useState<PublicLink | null>(null);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDeleteLinkSlug, setConfirmDeleteLinkSlug] = useState<string | null>(null);
  const [confirmDeleteRecordId, setConfirmDeleteRecordId] = useState<string | null>(null);

  // Records filters
  const [searchQuery, setSearchQuery] = useState('');
  const [filterLinkSlug, setFilterLinkSlug] = useState('all');
  const [filterExported, setFilterExported] = useState<'all' | 'pending' | 'exported'>('all');

  // Settings form state
  const [businessName, setBusinessName] = useState('');
  const [defaultPixelId, setDefaultPixelId] = useState('');
  const [defaultWhatsapp, setDefaultWhatsapp] = useState(DEFAULT_WHATSAPP);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsSavedMsg, setSettingsSavedMsg] = useState('');
  const [creatingQuickLink, setCreatingQuickLink] = useState(false);
  const [homeSlug, setHomeSlug] = useState<string | null>(null);
  const [homeOwnerId, setHomeOwnerId] = useState<string | null>(null);
  const [updatingHomeSlug, setUpdatingHomeSlug] = useState<string | null>(null);

  const uid = user.uid;

  useEffect(() => {
    if (!uid) return;
    setLoadingData(true);

    const linksQuery = query(
      collection(db, 'publicLinks'),
      where('ownerId', '==', uid),
      limit(100)
    );

    const unsubLinks = onSnapshot(
      linksQuery,
      (snap) => {
        const items = snap.docs.map((d) => d.data() as PublicLink);
        items.sort((a, b) => {
          const ta = a.createdAt?.toMillis?.() || 0;
          const tb = b.createdAt?.toMillis?.() || 0;
          return tb - ta;
        });
        setLinks(items);
        setLoadingData(false);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'publicLinks');
      }
    );

    const recordsQuery = query(
      collection(db, 'redirects'),
      where('ownerId', '==', uid),
      limit(250)
    );

    const unsubRecords = onSnapshot(
      recordsQuery,
      (snap) => {
        const items = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<RedirectRecord, 'id'>),
        }));
        items.sort((a, b) => {
          const ta = a.createdAt?.toMillis?.() || 0;
          const tb = b.createdAt?.toMillis?.() || 0;
          return tb - ta;
        });
        setRecords(items);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'redirects');
      }
    );

    return () => {
      unsubLinks();
      unsubRecords();
    };
  }, [uid]);

  useEffect(() => {
    if (!uid) return;
    let active = true;
    async function loadSettings() {
      try {
        const snap = await getDoc(doc(db, 'users', uid));
        if (!active) return;
        if (snap.exists()) {
          const data = snap.data() as UserSettings;
          setSettings(data);
          setBusinessName(data.businessName || '');
          setDefaultPixelId(data.defaultPixelId || '');
          setDefaultWhatsapp(data.defaultWhatsapp || DEFAULT_WHATSAPP);
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, `users/${uid}`);
      }
    }
    async function loadHomeConfig() {
      try {
        const snap = await getDoc(doc(db, 'siteConfig', 'home'));
        if (!active) return;
        if (snap.exists()) {
          const data = snap.data();
          setHomeSlug(data?.primarySlug || null);
          setHomeOwnerId(data?.ownerId || null);
        } else {
          setHomeSlug(null);
          setHomeOwnerId(null);
        }
      } catch {
        // Ignore read error
      }
    }
    loadSettings();
    loadHomeConfig();
    return () => {
      active = false;
    };
  }, [uid]);

  useEffect(() => {
    if (!uid || loadingData || homeSlug !== null || links.length === 0) return;
    const preferred =
      links.find((l) => l.isActive && l.slug === 'usado-facil') ||
      links.find((l) => l.isActive);
    if (!preferred) return;
    const targetSlug = preferred.slug;

    let active = true;
    async function ensureHomeConfig() {
      try {
        const snap = await getDoc(doc(db, 'siteConfig', 'home'));
        if (!active) return;
        if (snap.exists()) {
          setHomeSlug(snap.data()?.primarySlug || null);
          setHomeOwnerId(snap.data()?.ownerId || null);
          return;
        }
        await setDoc(doc(db, 'siteConfig', 'home'), {
          primarySlug: targetSlug,
          ownerId: uid,
          updatedAt: serverTimestamp(),
        });
        if (active) {
          setHomeSlug(targetSlug);
          setHomeOwnerId(uid);
        }
      } catch {
        // Non-blocking
      }
    }
    ensureHomeConfig();
    return () => {
      active = false;
    };
  }, [uid, loadingData, homeSlug, links]);

  const getPublicUrl = (slug: string, utmPreset: 'none' | 'meta' | 'instagram' = 'none') => {
    const base = `${window.location.origin}/${encodeURIComponent(slug)}`;
    if (utmPreset === 'instagram') {
      return `${base}?utm_source=instagram&utm_medium=bio&utm_campaign=usado_facil`;
    }
    if (utmPreset === 'meta') {
      return `${base}?utm_source=meta&utm_medium=cpc&utm_campaign=whatsapp`;
    }
    return base;
  };

  const handleCopy = async (text: string, id: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const handleToggleLinkActive = async (link: PublicLink) => {
    try {
      await updateDoc(doc(db, 'publicLinks', link.slug), {
        isActive: !link.isActive,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `publicLinks/${link.slug}`);
    }
  };

  const handleDeleteLink = async (slug: string) => {
    try {
      await deleteDoc(doc(db, 'publicLinks', slug));
      setConfirmDeleteLinkSlug(null);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `publicLinks/${slug}`);
    }
  };

  const handleToggleRecordExported = async (rec: RedirectRecord) => {
    try {
      await updateDoc(doc(db, 'redirects', rec.id), {
        exportedToMeta: !rec.exportedToMeta,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `redirects/${rec.id}`);
    }
  };

  const handleDeleteRecord = async (id: string) => {
    try {
      await deleteDoc(doc(db, 'redirects', id));
      setConfirmDeleteRecordId(null);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `redirects/${id}`);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setSettingsSavedMsg('');
    const cleanWhatsapp = defaultWhatsapp ? normalizePhoneDigits(defaultWhatsapp) : '';
    const cleanPixel = digitsOnly(defaultPixelId).slice(0, 32);
    const cleanBusiness = businessName.trim().slice(0, 100);

    try {
      const ref = doc(db, 'users', uid);
      if (settings) {
        await updateDoc(ref, {
          businessName: cleanBusiness,
          defaultPixelId: cleanPixel,
          defaultWhatsapp: cleanWhatsapp,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          businessName: cleanBusiness,
          defaultPixelId: cleanPixel,
          defaultWhatsapp: cleanWhatsapp,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      setSettings({
        businessName: cleanBusiness,
        defaultPixelId: cleanPixel,
        defaultWhatsapp: cleanWhatsapp,
        createdAt: settings?.createdAt || (serverTimestamp() as unknown as UserSettings['createdAt']),
        updatedAt: serverTimestamp() as unknown as UserSettings['updatedAt'],
      });
      setSettingsSavedMsg('Configurações salvas no banco de dados.');
      setTimeout(() => setSettingsSavedMsg(''), 3000);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
    } finally {
      setSavingSettings(false);
    }
  };

  const handleQuickCreateDefaultLink = async () => {
    setCreatingQuickLink(true);
    const safeSuffix = uid
      .slice(0, 6)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '0');
    let quickSlug = 'usado-facil';
    const targetPhone = settings?.defaultWhatsapp || DEFAULT_WHATSAPP;
    try {
      const existingDefault = await getDoc(doc(db, 'publicLinks', quickSlug));
      if (existingDefault.exists() && existingDefault.data()?.ownerId !== uid) {
        quickSlug = `usado-facil-${safeSuffix}`;
      }
      await setDoc(doc(db, 'publicLinks', quickSlug), {
        slug: quickSlug,
        ownerId: uid,
        title: 'Usado Fácil — Veículos em Paraíso do Tocantins',
        subtitle: 'Informe seu WhatsApp abaixo para encontrar veículos particulares e de lojas em Paraíso do Tocantins.',
        destinationPhone: targetPhone,
        defaultMessage: 'Olá, tudo bem? Vim pelo Instagram da Usado Fácil, gostaria de adquirir um veículo!',
        captureMode: 'capture_lead',
        buttonText: 'Continuar para o WhatsApp',
        pixelId: settings?.defaultPixelId || '',
        metaEventName: 'Lead',
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      if (!homeSlug) {
        try {
          const homeSnap = await getDoc(doc(db, 'siteConfig', 'home'));
          if (!homeSnap.exists()) {
            await setDoc(doc(db, 'siteConfig', 'home'), {
              primarySlug: quickSlug,
              ownerId: uid,
              updatedAt: serverTimestamp(),
            });
            setHomeSlug(quickSlug);
            setHomeOwnerId(uid);
          }
        } catch {
          // Non-blocking
        }
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `publicLinks/${quickSlug}`);
    } finally {
      setCreatingQuickLink(false);
    }
  };

  const handleSetHomeSlug = async (slug: string) => {
    setUpdatingHomeSlug(slug);
    try {
      const ref = doc(db, 'siteConfig', 'home');
      const snap = await getDoc(ref);
      if (snap.exists()) {
        await updateDoc(ref, {
          primarySlug: slug,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          primarySlug: slug,
          ownerId: uid,
          updatedAt: serverTimestamp(),
        });
        setHomeOwnerId(uid);
      }
      setHomeSlug(slug);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'siteConfig/home');
    } finally {
      setUpdatingHomeSlug(null);
    }
  };

  // Metrics
  const uniquePhoneCount = useMemo(() => {
    const set = new Set(records.map((r) => r.phoneNumber));
    return set.size;
  }, [records]);

  const pixelFiredCount = useMemo(
    () => records.filter((r) => r.pixelFired).length,
    [records]
  );

  const pendingMetaCount = useMemo(
    () => records.filter((r) => !r.exportedToMeta).length,
    [records]
  );

  const linkCounts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const r of records) {
      map[r.linkSlug] = (map[r.linkSlug] || 0) + 1;
    }
    return map;
  }, [records]);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return records.filter((r) => {
      if (filterLinkSlug !== 'all' && r.linkSlug !== filterLinkSlug) return false;
      if (filterExported === 'pending' && r.exportedToMeta) return false;
      if (filterExported === 'exported' && !r.exportedToMeta) return false;
      if (!q) return true;
      return (
        r.phoneNumber.includes(q) ||
        r.leadName.toLowerCase().includes(q) ||
        r.linkSlug.toLowerCase().includes(q) ||
        r.linkTitle.toLowerCase().includes(q) ||
        r.utmCampaign.toLowerCase().includes(q) ||
        r.utmSource.toLowerCase().includes(q)
      );
    });
  }, [records, searchQuery, filterLinkSlug, filterExported]);

  const activeNavLabel = NAV_ITEMS.find((n) => n.id === activeTab)?.label || 'Visão Geral';

  return (
    <div className="min-h-screen bg-[#F6F5F2] flex">
      {/* Mobile Sidebar Backdrop */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 lg:hidden"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* Obsidian & Gold Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-64 bg-[#0E0E11] border-r border-white/10 text-zinc-200 flex flex-col justify-between transition-transform duration-200 lg:static lg:translate-x-0 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="h-16 px-4 border-b border-white/10 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <UsadoFacilLogo variant="sidebar" className="h-9" />
              <span className="font-display text-sm font-bold tracking-tight text-white truncate">
                Usado Facil Leads
              </span>
            </div>
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              className="p-1.5 text-zinc-400 hover:text-white lg:hidden"
              aria-label="Fechar menu"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <nav className="p-3 space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileNavOpen(false);
                  }}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-amber-500/15 text-amber-400'
                      : 'text-zinc-400 hover:bg-white/5 hover:text-white'
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      isActive ? 'text-amber-400' : 'text-zinc-500'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-4 border-t border-white/10 space-y-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-white truncate">
              {user.displayName || 'Conta Conectada'}
            </p>
            <p className="text-xs text-zinc-400 truncate">{user.email}</p>
          </div>
          <button
            type="button"
            onClick={() => signOutUser()}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 border border-white/15 rounded-lg text-xs font-medium text-zinc-300 hover:bg-white/5 hover:text-white transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sair da conta
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="h-16 bg-white border-b border-zinc-200 px-4 sm:px-8 flex items-center justify-between gap-8 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="p-2 text-zinc-600 hover:text-neutral-900 lg:hidden"
              aria-label="Abrir menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm text-zinc-500 whitespace-nowrap truncate">
              <span>Painel</span>
              <span aria-hidden="true">/</span>
              <span className="font-semibold text-neutral-900">{activeNavLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => {
                setEditingLink(null);
                setShowLinkModal(true);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 bg-amber-500 text-neutral-950 text-sm font-bold rounded-lg hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              Novo Link WhatsApp
            </button>
          </div>
        </header>

        {/* Viewport Body */}
        <main className="flex-1 p-4 sm:p-8 max-w-7xl w-full mx-auto space-y-8">
          {activeTab === 'overview' && (
            <>
              {/* 4-column KPI Strip */}
              <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <div className="bg-white border border-zinc-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-zinc-500">
                    Total de Redirecionamentos
                  </p>
                  <p className="text-2xl font-bold text-neutral-900 mt-1.5 font-mono tabular-nums">
                    {records.length}
                  </p>
                  <p className="text-xs text-zinc-500 mt-1">
                    {links.length} links criados
                  </p>
                </div>

                <div className="bg-white border border-zinc-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-zinc-500">
                    Números Únicos Registrados
                  </p>
                  <p className="text-2xl font-bold text-neutral-900 mt-1.5 font-mono tabular-nums">
                    {uniquePhoneCount}
                  </p>
                  <p className="text-xs text-zinc-500 mt-1">
                    Normalizados em E.164 + SHA-256
                  </p>
                </div>

                <div className="bg-white border border-zinc-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-zinc-500">
                    Eventos Meta Pixel Disparados
                  </p>
                  <p className="text-2xl font-bold text-neutral-900 mt-1.5 font-mono tabular-nums">
                    {pixelFiredCount}
                  </p>
                  <p className="text-xs text-zinc-500 mt-1">
                    Com Advanced Matching (ph)
                  </p>
                </div>

                <div className="bg-white border border-zinc-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-zinc-500">
                    Pendentes para Exportação Meta
                  </p>
                  <p className="text-2xl font-bold text-amber-600 mt-1.5 font-mono tabular-nums">
                    {pendingMetaCount}
                  </p>
                  <p className="text-xs text-zinc-500 mt-1">
                    Prontos para CSV e CAPI
                  </p>
                </div>
              </section>

              {/* Root Bio Link Banner */}
              {homeSlug && (
                <section className="bg-[#0E0E11] border border-amber-500/30 text-white rounded-xl p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <p className="text-xs font-semibold text-amber-400">
                      Link Direto da Bio &amp; Meta Ads (abre somente o redirecionamento)
                    </p>
                    <p className="text-base sm:text-lg font-mono font-bold truncate">
                      {window.location.origin}
                    </p>
                    <p className="text-xs text-zinc-400">
                      Exibindo o link <span className="font-mono text-white">/{homeSlug}</span> na página inicial · Seu painel administrativo fica em{' '}
                      <span className="font-mono text-amber-300">{window.location.origin}/painel</span>
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleCopy(window.location.origin, 'copy-root-home')}
                      className="inline-flex items-center gap-1.5 px-4 py-2 bg-amber-500 text-neutral-950 rounded-lg text-xs font-bold hover:bg-amber-400 transition-colors whitespace-nowrap"
                    >
                      {copiedId === 'copy-root-home' ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          Link da Bio Copiado
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          Copiar Link da Bio
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onTestLink(homeSlug)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white/10 text-white rounded-lg text-xs font-semibold hover:bg-white/20 transition-colors whitespace-nowrap"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Testar
                    </button>
                  </div>
                </section>
              )}

              {/* Quick Links Section */}
              <section className="bg-white border border-zinc-200 rounded-xl overflow-hidden">
                <div className="px-6 py-4 border-b border-zinc-200 flex items-center justify-between gap-4">
                  <div>
                    <h2 className="text-base font-bold text-neutral-900">
                      Seus Links de Redirecionamento
                    </h2>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      Compartilhe o link nos anúncios ou bio; todo acesso registra o número no banco de dados.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('links')}
                    className="text-xs font-semibold text-amber-700 hover:text-amber-800 whitespace-nowrap"
                  >
                    Gerenciar todos
                  </button>
                </div>

                {loadingData ? (
                  <div className="p-6 space-y-3">
                    <div className="h-12 bg-zinc-100 rounded-lg animate-pulse" />
                    <div className="h-12 bg-zinc-100 rounded-lg animate-pulse" />
                  </div>
                ) : links.length === 0 ? (
                  <div className="p-10 text-center">
                    <div className="w-11 h-11 rounded-lg bg-amber-50 text-amber-700 flex items-center justify-center mx-auto mb-3">
                      <Link2 className="w-5 h-5" />
                    </div>
                    <h3 className="text-sm font-semibold text-neutral-900">
                      Nenhum link de redirecionamento criado
                    </h3>
                    <p className="text-xs text-zinc-600 max-w-md mx-auto mt-1 mb-5">
                      Gere seu link instantaneamente para o WhatsApp{' '}
                      <span className="font-mono font-semibold text-neutral-800">
                        {formatPhoneDisplay(settings?.defaultWhatsapp || DEFAULT_WHATSAPP)}
                      </span>{' '}
                      ou personalize os parâmetros de campanha e Meta Pixel.
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-3">
                      <button
                        type="button"
                        disabled={creatingQuickLink}
                        onClick={handleQuickCreateDefaultLink}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-amber-500 text-neutral-950 text-sm font-bold rounded-lg hover:bg-amber-400 disabled:opacity-60 transition-colors whitespace-nowrap"
                      >
                        <MessageCircle className="w-4 h-4" />
                        {creatingQuickLink
                          ? 'Gerando link...'
                          : 'Gerar Link Padrão Usado Fácil'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingLink(null);
                          setShowLinkModal(true);
                        }}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-zinc-300 text-neutral-800 text-sm font-semibold rounded-lg hover:bg-zinc-50 transition-colors whitespace-nowrap"
                      >
                        <Plus className="w-4 h-4" />
                        Personalizar Novo Link
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="divide-y divide-zinc-100">
                    {links.slice(0, 5).map((link) => {
                      const url = getPublicUrl(link.slug);
                      const count = linkCounts[link.slug] || 0;
                      return (
                        <div
                          key={link.slug}
                          className="px-6 py-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4 hover:bg-zinc-50/70 transition-colors"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
                              <span className="truncate">{link.title}</span>
                              {homeSlug === link.slug && (
                                <span className="text-xs font-semibold text-amber-700">
                                  · Principal (/)
                                </span>
                              )}
                              <span className="text-zinc-300" aria-hidden="true">·</span>
                              <span
                                className={`text-xs font-medium ${
                                  link.isActive ? 'text-green-700' : 'text-zinc-400'
                                }`}
                              >
                                {link.isActive ? 'Ativo' : 'Pausado'}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500 mt-1">
                              <span className="font-mono text-neutral-800 font-medium">
                                /{link.slug}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>Destino: {formatPhoneDisplay(link.destinationPhone)}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {count} {count === 1 ? 'registro' : 'registros'}
                              </span>
                              {link.pixelId && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono">
                                    Pixel {link.pixelId} ({link.metaEventName})
                                  </span>
                                </>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleCopy(url, `copy-${link.slug}`)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-500 text-neutral-950 rounded-lg text-xs font-bold hover:bg-amber-400 transition-colors whitespace-nowrap"
                            >
                              {copiedId === `copy-${link.slug}` ? (
                                <>
                                  <Check className="w-3.5 h-3.5" />
                                  Link Curto Copiado
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" />
                                  Copiar Link Curto
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCopy(getPublicUrl(link.slug, 'instagram'), `ig-${link.slug}`)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-zinc-200 rounded-lg text-xs font-medium text-zinc-700 hover:bg-zinc-50 transition-colors whitespace-nowrap"
                            >
                              {copiedId === `ig-${link.slug}` ? (
                                <>
                                  <Check className="w-3.5 h-3.5 text-amber-600" />
                                  UTM Copiado
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" />
                                  Copiar c/ UTM
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => onTestLink(link.slug)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-neutral-900 text-white rounded-lg text-xs font-medium hover:bg-neutral-800 transition-colors whitespace-nowrap"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              Testar Link
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Recent Redirect Records */}
              <section className="bg-white border border-zinc-200 rounded-xl overflow-hidden">
                <div className="px-6 py-4 border-b border-zinc-200 flex items-center justify-between gap-4">
                  <div>
                    <h2 className="text-base font-bold text-neutral-900">
                      Últimos Números Registrados
                    </h2>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      Atualização automática sempre que houver um novo redirecionamento.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('records')}
                    className="text-xs font-semibold text-amber-700 hover:text-amber-800 whitespace-nowrap"
                  >
                    Ver banco completo
                  </button>
                </div>

                {records.length === 0 ? (
                  <div className="p-8 text-center text-xs text-zinc-500">
                    Nenhum redirecionamento registrado até o momento. Clique em &quot;Testar Link&quot; em um dos seus links para simular uma captura.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-zinc-200 text-xs font-semibold text-zinc-500 bg-zinc-50/70">
                          <th className="py-2.5 px-6">Data / Hora</th>
                          <th className="py-2.5 px-4">Número Registrado</th>
                          <th className="py-2.5 px-4">Link / Campanha</th>
                          <th className="py-2.5 px-4">Meta Pixel</th>
                          <th className="py-2.5 px-6 text-right">Status Meta</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-100 text-sm">
                        {records.slice(0, 6).map((rec) => (
                          <tr key={rec.id} className="hover:bg-zinc-50/70">
                            <td className="py-3 px-6 text-xs text-zinc-500 font-mono tabular-nums whitespace-nowrap">
                              {formatRecordDate(rec)}
                            </td>
                            <td className="py-3 px-4 font-mono tabular-nums text-neutral-900 font-medium whitespace-nowrap">
                              {formatPhoneDisplay(rec.phoneNumber)}
                            </td>
                            <td className="py-3 px-4 text-xs text-zinc-600">
                              <span className="font-medium text-neutral-800">{rec.linkTitle}</span>
                              {rec.utmCampaign && (
                                <span className="text-zinc-400"> · {rec.utmCampaign}</span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-xs text-zinc-600 whitespace-nowrap">
                              {rec.metaEventName} · {rec.pixelFired ? 'Disparado' : 'Apenas DB'}
                            </td>
                            <td className="py-3 px-6 text-right text-xs whitespace-nowrap">
                              <span
                                className={
                                  rec.exportedToMeta
                                    ? 'text-green-700 font-medium'
                                    : 'text-amber-700 font-medium'
                                }
                              >
                                {rec.exportedToMeta ? 'Exportado' : 'Pendente'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}

          {activeTab === 'links' && (
            <section className="bg-white border border-zinc-200 rounded-xl overflow-hidden">
              <div className="px-6 py-4 border-b border-zinc-200 flex items-center justify-between gap-4">
                <div>
                  <h2 className="text-base font-bold text-neutral-900">
                    Gerenciador de Links WhatsApp
                  </h2>
                  <p className="text-xs text-zinc-500 mt-0.5">
                    Configure múltiplos links com números de destino, mensagens e IDs de Meta Pixel independentes.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setEditingLink(null);
                    setShowLinkModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-neutral-900 text-white text-xs font-semibold rounded-lg hover:bg-neutral-800 transition-colors whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Novo Link
                </button>
              </div>

              {links.length === 0 ? (
                <div className="p-10 text-center">
                  <p className="text-sm text-zinc-600 mb-4">
                    Você ainda não criou nenhum link de redirecionamento.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingLink(null);
                      setShowLinkModal(true);
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2 bg-amber-500 text-neutral-950 text-sm font-bold rounded-lg hover:bg-amber-400 transition-colors"
                  >
                    <Plus className="w-4 h-4" />
                    Criar Link Agora
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-zinc-100">
                  {links.map((link) => {
                    const url = getPublicUrl(link.slug);
                    const igUrl = getPublicUrl(link.slug, 'instagram');
                    const utmUrl = getPublicUrl(link.slug, 'meta');
                    const total = linkCounts[link.slug] || 0;

                    return (
                      <div key={link.slug} className="p-6 space-y-4">
                        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
                          <div className="space-y-1.5 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-base font-bold text-neutral-900">
                                {link.title}
                              </h3>
                              <span className="text-zinc-300" aria-hidden="true">·</span>
                              <span
                                className={`text-xs font-semibold ${
                                  link.isActive ? 'text-green-700' : 'text-zinc-400'
                                }`}
                              >
                                {link.isActive ? 'Ativo' : 'Pausado'}
                              </span>
                              <span className="text-zinc-300" aria-hidden="true">·</span>
                              <span className="text-xs text-zinc-500">
                                {link.captureMode === 'capture_lead'
                                  ? 'Captura WhatsApp do Lead'
                                  : 'Redirecionamento Direto'}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-600">
                              <span>Destino:</span>
                              <span className="font-mono text-neutral-900">
                                {formatPhoneDisplay(link.destinationPhone)}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {total} {total === 1 ? 'número salvo' : 'números salvos'}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>
                                Meta Pixel: {link.pixelId ? `${link.pixelId} (${link.metaEventName})` : `Não definido (${link.metaEventName})`}
                              </span>
                            </div>

                            <p className="text-xs font-mono text-zinc-500 break-all">
                              {url}
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleCopy(url, `url-${link.slug}`)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-500 text-neutral-950 rounded-lg text-xs font-bold hover:bg-amber-400 whitespace-nowrap"
                            >
                              {copiedId === `url-${link.slug}` ? (
                                <Check className="w-3.5 h-3.5" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                              {copiedId === `url-${link.slug}` ? 'Link Curto Copiado' : 'Copiar Link Curto'}
                            </button>

                            <button
                              type="button"
                              onClick={() => handleCopy(igUrl, `ig-tab-${link.slug}`)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-zinc-200 rounded-lg text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap"
                            >
                              {copiedId === `ig-tab-${link.slug}` ? (
                                <Check className="w-3.5 h-3.5 text-amber-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                              {copiedId === `ig-tab-${link.slug}` ? 'UTM Bio Copiado' : 'Copiar c/ UTM Bio'}
                            </button>

                            <button
                              type="button"
                              onClick={() => handleCopy(utmUrl, `utm-${link.slug}`)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-zinc-200 rounded-lg text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap"
                            >
                              {copiedId === `utm-${link.slug}` ? (
                                <Check className="w-3.5 h-3.5 text-amber-600" />
                              ) : (
                                <Activity className="w-3.5 h-3.5" />
                              )}
                              {copiedId === `utm-${link.slug}` ? 'UTM Copiado' : 'Copiar c/ UTM Meta'}
                            </button>

                            <button
                              type="button"
                              onClick={() => onTestLink(link.slug)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-neutral-900 text-white rounded-lg text-xs font-medium hover:bg-neutral-800 whitespace-nowrap"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              Testar
                            </button>

                            <button
                              type="button"
                              onClick={() => handleToggleLinkActive(link)}
                              className="px-3 py-1.5 border border-zinc-200 rounded-lg text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap"
                            >
                              {link.isActive ? 'Pausar' : 'Ativar'}
                            </button>

                            {link.isActive &&
                              homeSlug !== link.slug &&
                              (!homeOwnerId || homeOwnerId === uid || user.email === 'kupferman47@gmail.com') && (
                                <button
                                  type="button"
                                  disabled={updatingHomeSlug === link.slug}
                                  onClick={() => handleSetHomeSlug(link.slug)}
                                  className="px-3 py-1.5 border border-amber-300 bg-amber-50 rounded-lg text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-60 whitespace-nowrap"
                                >
                                  {updatingHomeSlug === link.slug ? 'Definindo...' : 'Usar na raiz (/)'}
                                </button>
                              )}

                            {homeSlug === link.slug && (
                              <span className="px-2.5 py-1.5 text-amber-700 text-xs font-semibold whitespace-nowrap">
                                Principal (/)
                              </span>
                            )}

                            <button
                              type="button"
                              onClick={() => {
                                setEditingLink(link);
                                setShowLinkModal(true);
                              }}
                              aria-label="Editar link"
                              className="p-1.5 border border-zinc-200 rounded-lg text-zinc-600 hover:text-neutral-900 hover:bg-zinc-50"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>

                            {confirmDeleteLinkSlug === link.slug ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleDeleteLink(link.slug)}
                                  className="px-2.5 py-1.5 bg-red-600 text-white rounded-lg text-xs font-medium hover:bg-red-700 whitespace-nowrap"
                                >
                                  Confirmar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteLinkSlug(null)}
                                  className="px-2 py-1.5 text-xs text-zinc-600 hover:text-neutral-900"
                                >
                                  Cancelar
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteLinkSlug(link.slug)}
                                aria-label="Excluir link"
                                className="p-1.5 border border-zinc-200 rounded-lg text-zinc-500 hover:text-red-600 hover:border-red-200"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {activeTab === 'records' && (
            <section className="bg-white border border-zinc-200 rounded-xl overflow-hidden">
              <div className="p-6 border-b border-zinc-200 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-neutral-900">
                      Banco de Dados Interno de Números
                    </h2>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      Todos os redirecionamentos ficam gravados com número E.164, hash SHA-256 e parâmetros de campanha.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('meta')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-amber-500 text-neutral-950 text-xs font-bold rounded-lg hover:bg-amber-400 transition-colors whitespace-nowrap"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    Exportar para Meta Pixel
                  </button>
                </div>

                <div className="flex flex-col md:flex-row md:items-center gap-3">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      placeholder="Buscar por número, nome, slug ou campanha UTM..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="w-full h-10 pl-9 pr-3 border border-zinc-200 rounded-lg text-sm text-neutral-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                  </div>

                  <select
                    value={filterLinkSlug}
                    onChange={(e) => setFilterLinkSlug(e.target.value)}
                    className="h-10 px-3 border border-zinc-200 rounded-lg text-sm bg-white text-neutral-800 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  >
                    <option value="all">Todos os links</option>
                    {links.map((l) => (
                      <option key={l.slug} value={l.slug}>
                        {l.title}
                      </option>
                    ))}
                  </select>

                  <div className="flex items-center gap-1 p-1 bg-zinc-100 rounded-lg shrink-0">
                    {(
                      [
                        { id: 'all', label: 'Todos' },
                        { id: 'pending', label: 'Pendentes' },
                        { id: 'exported', label: 'Exportados' },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setFilterExported(tab.id)}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          filterExported === tab.id
                            ? 'bg-white text-neutral-900 shadow-sm'
                            : 'text-zinc-600 hover:text-neutral-900'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {filteredRecords.length === 0 ? (
                <div className="p-10 text-center text-sm text-zinc-500">
                  Nenhum registro encontrado para os filtros aplicados.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-zinc-200 text-xs font-semibold text-zinc-500 bg-zinc-50/70">
                        <th className="py-3 px-6">Data / Hora</th>
                        <th className="py-3 px-4">Número (E.164)</th>
                        <th className="py-3 px-4">Hash SHA-256 (Meta)</th>
                        <th className="py-3 px-4">Link / Origem</th>
                        <th className="py-3 px-4">Evento Meta</th>
                        <th className="py-3 px-4">Status Exportação</th>
                        <th className="py-3 px-6 text-right">Ações</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100 text-sm">
                      {filteredRecords.map((rec) => (
                        <tr key={rec.id} className="hover:bg-zinc-50/70">
                          <td className="py-3 px-6 text-xs text-zinc-500 font-mono tabular-nums whitespace-nowrap">
                            {formatRecordDate(rec)}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <span className="font-mono tabular-nums font-semibold text-neutral-900">
                                {formatPhoneDisplay(rec.phoneNumber)}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleCopy(rec.phoneNumber, `ph-${rec.id}`)}
                                aria-label="Copiar número"
                                className="text-zinc-400 hover:text-neutral-700"
                              >
                                {copiedId === `ph-${rec.id}` ? (
                                  <Check className="w-3.5 h-3.5 text-amber-600" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                            {rec.leadName && (
                              <div className="text-xs text-zinc-500">{rec.leadName}</div>
                            )}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-xs text-zinc-500">
                                {rec.phoneSha256.slice(0, 14)}...
                              </span>
                              <button
                                type="button"
                                onClick={() => handleCopy(rec.phoneSha256, `sha-${rec.id}`)}
                                aria-label="Copiar hash SHA-256"
                                className="text-zinc-400 hover:text-neutral-700"
                              >
                                {copiedId === `sha-${rec.id}` ? (
                                  <Check className="w-3.5 h-3.5 text-amber-600" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                          </td>
                          <td className="py-3 px-4 text-xs text-zinc-600">
                            <div className="font-medium text-neutral-800">{rec.linkTitle}</div>
                            <div className="text-zinc-500">
                              {rec.captureType === 'lead_phone' ? 'Lead' : 'Direto'}
                              {rec.utmSource ? ` · ${rec.utmSource}` : ''}
                              {rec.utmCampaign ? ` / ${rec.utmCampaign}` : ''}
                            </div>
                            {rec.notes && (
                              <div className="text-amber-700 font-medium mt-0.5">
                                {rec.notes}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-xs text-zinc-600 whitespace-nowrap">
                            <div>{rec.metaEventName}</div>
                            <div className="text-zinc-400 font-mono">
                              {rec.pixelFired ? 'Pixel disparado' : 'Sem Pixel ID'}
                            </div>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => handleToggleRecordExported(rec)}
                              className={`text-xs font-medium underline-offset-2 hover:underline ${
                                rec.exportedToMeta ? 'text-green-700' : 'text-amber-700'
                              }`}
                            >
                              {rec.exportedToMeta ? 'Exportado' : 'Marcar exportado'}
                            </button>
                          </td>
                          <td className="py-3 px-6 text-right whitespace-nowrap">
                            {confirmDeleteRecordId === rec.id ? (
                              <span className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleDeleteRecord(rec.id)}
                                  className="text-xs font-semibold text-red-600 hover:text-red-700"
                                >
                                  Confirmar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteRecordId(null)}
                                  className="text-xs text-zinc-500 hover:text-neutral-800"
                                >
                                  Cancelar
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteRecordId(rec.id)}
                                aria-label="Excluir registro"
                                className="p-1.5 text-zinc-400 hover:text-red-600 transition-colors"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {activeTab === 'meta' && (
            <MetaPixelView
              records={records}
              links={links}
              onRefresh={() => {}}
            />
          )}

          {activeTab === 'settings' && (
            <section className="max-w-2xl bg-white border border-zinc-200 rounded-xl p-6">
              <h2 className="text-base font-bold text-neutral-900">
                Configurações Padrão da Conta
              </h2>
              <p className="text-xs text-zinc-500 mt-1 mb-6">
                Estes valores preenchem automaticamente os novos links de redirecionamento criados por você.
              </p>

              <form onSubmit={handleSaveSettings} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-neutral-800 mb-1.5">
                    Nome do Negócio / Marca
                  </label>
                  <input
                    type="text"
                    maxLength={100}
                    placeholder="Ex: Usado Fácil"
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                    className="w-full h-10 px-3 border border-zinc-200 rounded-lg text-sm text-neutral-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-neutral-800 mb-1.5">
                    Meta Pixel ID Padrão
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={32}
                    placeholder="Ex: 123456789012345"
                    value={defaultPixelId}
                    onChange={(e) => setDefaultPixelId(digitsOnly(e.target.value))}
                    className="w-full h-10 px-3 border border-zinc-200 rounded-lg text-sm font-mono tabular-nums text-neutral-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-neutral-800 mb-1.5">
                    WhatsApp Padrão de Destino
                  </label>
                  <input
                    type="tel"
                    maxLength={20}
                    placeholder="5566996809480"
                    value={defaultWhatsapp}
                    onChange={(e) => setDefaultWhatsapp(digitsOnly(e.target.value))}
                    className="w-full h-10 px-3 border border-zinc-200 rounded-lg text-sm font-mono tabular-nums text-neutral-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                <div className="pt-2 flex items-center gap-4">
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="px-5 py-2 bg-amber-500 text-neutral-950 text-sm font-bold rounded-lg hover:bg-amber-400 disabled:opacity-60 transition-colors whitespace-nowrap"
                  >
                    {savingSettings ? 'Salvando...' : 'Salvar Configurações'}
                  </button>
                  {settingsSavedMsg && (
                    <span className="text-xs font-medium text-green-700">
                      {settingsSavedMsg}
                    </span>
                  )}
                </div>
              </form>
            </section>
          )}
        </main>
      </div>

      {showLinkModal && (
        <LinkFormModal
          ownerId={uid}
          editingLink={editingLink}
          defaultPixelId={settings?.defaultPixelId}
          defaultWhatsapp={settings?.defaultWhatsapp || DEFAULT_WHATSAPP}
          homeSlug={homeSlug}
          onHomeSlugUpdated={(nextSlug) => {
            setHomeSlug(nextSlug);
            if (!homeOwnerId) setHomeOwnerId(uid);
          }}
          onClose={() => {
            setShowLinkModal(false);
            setEditingLink(null);
          }}
          onSaved={() => {
            setShowLinkModal(false);
            setEditingLink(null);
          }}
        />
      )}
    </div>
  );
};
