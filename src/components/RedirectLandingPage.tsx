import React, { useEffect, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  getDoc,
  serverTimestamp,
} from 'firebase/firestore';
import {
  ArrowLeft,
  ArrowRight,
  Bike,
  Car,
  Check,
  ExternalLink,
  Lock,
  MapPin,
  MessageCircle,
  Phone,
  ShieldCheck,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  buildWhatsAppUrl,
  digitsOnly,
  fireMetaPixelEvent,
  formatPhoneDisplay,
  generateEventId,
  isValidPhoneDigits,
  isValidSlugFormat,
  maskBrazilianPhoneInput,
  sha256Hex,
} from '../lib/phoneAndMeta';
import { PublicLink } from '../types';
import { UsadoFacilLogo } from './UsadoFacilLogo';

interface RedirectLandingPageProps {
  slug: string;
  initialLink?: PublicLink | null;
  isPreview?: boolean;
  onExitToDashboard?: () => void;
  onOpenAdminShortcut?: () => void;
}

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

function readCachedLink(slug: string): PublicLink | null {
  try {
    const raw = localStorage.getItem(`usado_facil_link_${slug}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PublicLink;
    if (parsed && parsed.slug === slug && parsed.destinationPhone) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writeCachedLink(slug: string, link: PublicLink | null) {
  try {
    if (!link) {
      localStorage.removeItem(`usado_facil_link_${slug}`);
      return;
    }
    const { createdAt: _c, updatedAt: _u, ...serializable } = link;
    localStorage.setItem(`usado_facil_link_${slug}`, JSON.stringify(serializable));
  } catch {
    // Ignore storage errors
  }
}

const COUNTRY_CODES = [
  { code: '55', label: 'BR +55' },
  { code: '351', label: 'PT +351' },
  { code: '1', label: 'US +1' },
];

type VehicleType = 'carro' | 'moto';

const VEHICLE_BUDGET_CONFIG: Record<
  VehicleType,
  { label: string; min: number; max: number; step: number; defaultValue: number; minLabel: string; maxLabel: string }
> = {
  carro: {
    label: 'Comprar carro',
    min: 15000,
    max: 350000,
    step: 5000,
    defaultValue: 80000,
    minLabel: 'R$ 15 mil',
    maxLabel: 'R$ 350 mil',
  },
  moto: {
    label: 'Comprar moto',
    min: 5000,
    max: 100000,
    step: 1000,
    defaultValue: 20000,
    minLabel: 'R$ 5 mil',
    maxLabel: 'R$ 100 mil',
  },
};

function formatBrl(value: number): string {
  return value.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    maximumFractionDigits: 0,
  });
}

function buildPreferenceSummary(vehicleType: VehicleType, budget: number): string {
  return `${VEHICLE_BUDGET_CONFIG[vehicleType].label} · Valor até ${formatBrl(budget)}`;
}

function buildComposedMessage(baseMsg: string, preferenceSummary: string): string {
  const cleanBase = baseMsg.trim();
  if (!preferenceSummary) return cleanBase;
  const interestText = `Interesse: ${preferenceSummary}`;
  return cleanBase ? `${cleanBase}\n\n${interestText}` : interestText;
}

export const RedirectLandingPage: React.FC<RedirectLandingPageProps> = ({
  slug,
  initialLink = null,
  isPreview = false,
  onExitToDashboard,
  onOpenAdminShortcut,
}) => {
  const cachedOrInitial = initialLink?.slug === slug ? initialLink : readCachedLink(slug);
  const [link, setLink] = useState<PublicLink | null>(cachedOrInitial);
  const [loading, setLoading] = useState(!cachedOrInitial);
  const [notFound, setNotFound] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  const [countryCode, setCountryCode] = useState('55');
  const [phoneInput, setPhoneInput] = useState('');
  const [leadName, setLeadName] = useState('');
  const [vehicleType, setVehicleType] = useState<VehicleType>('carro');
  const [carBudget, setCarBudget] = useState<number>(VEHICLE_BUDGET_CONFIG.carro.defaultValue);
  const [motoBudget, setMotoBudget] = useState<number>(VEHICLE_BUDGET_CONFIG.moto.defaultValue);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const activeBudgetConfig = VEHICLE_BUDGET_CONFIG[vehicleType];
  const activeBudget = vehicleType === 'carro' ? carBudget : motoBudget;
  const preferenceSummary = buildPreferenceSummary(vehicleType, activeBudget);

  const [redirectState, setRedirectState] = useState<{
    done: boolean;
    waUrl: string;
    recordedPhone: string;
    pixelFired: boolean;
    eventId: string;
  } | null>(null);

  const directExecutedRef = useRef(false);

  const searchParams = new URLSearchParams(window.location.search);
  const rawUtmSource = searchParams.get('utm_source') || '';
  const referrerHost = (() => {
    if (!document.referrer) return '';
    try {
      return new URL(document.referrer).hostname.toLowerCase();
    } catch {
      return '';
    }
  })();
  const inferredSource =
    rawUtmSource ||
    (referrerHost.includes('instagram')
      ? 'instagram'
      : referrerHost.includes('facebook') || referrerHost.includes('fb.')
        ? 'facebook'
        : '');
  const utmSource = inferredSource.slice(0, 100);
  const utmMedium = (
    searchParams.get('utm_medium') || (inferredSource === 'instagram' ? 'bio' : '')
  ).slice(0, 100);
  const utmCampaign = (searchParams.get('utm_campaign') || slug).slice(0, 120);
  const fbclid = (searchParams.get('fbclid') || '').slice(0, 200);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = link?.title
      ? `${link.title} — Usado Fácil`
      : 'Usado Fácil — Atendimento WhatsApp';
    return () => {
      document.title = previousTitle;
    };
  }, [link?.title]);

  useEffect(() => {
    let active = true;
    const preloaded = initialLink?.slug === slug ? initialLink : readCachedLink(slug);
    if (preloaded) {
      setLink(preloaded);
      setLoading(false);
      setNotFound(false);
      setLoadFailed(false);
    } else {
      setLoading(true);
      setNotFound(false);
      setLoadFailed(false);
    }

    async function fetchLink() {
      if (!isValidSlugFormat(slug)) {
        if (active) {
          setNotFound(true);
          setLoading(false);
        }
        return;
      }
      try {
        const snap = await withTimeout(getDoc(doc(db, 'publicLinks', slug)), 5000);
        if (!active) return;
        if (!snap.exists()) {
          writeCachedLink(slug, null);
          setLink(null);
          setNotFound(true);
        } else {
          const fresh = snap.data() as PublicLink;
          writeCachedLink(slug, fresh);
          setLink(fresh);
          setNotFound(false);
        }
        setLoadFailed(false);
      } catch (err) {
        if (!active) return;
        if (!preloaded) {
          const msg = err instanceof Error ? err.message : '';
          if (msg.includes('Missing or insufficient permissions')) {
            handleFirestoreError(err, OperationType.GET, `publicLinks/${slug}`);
          } else {
            setLoadFailed(true);
          }
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void fetchLink();
    return () => {
      active = false;
    };
  }, [slug, initialLink, retryCount]);

  const executeRedirectLog = async (
    targetLink: PublicLink,
    phoneDigits: string,
    captureType: 'lead_phone' | 'destination_direct',
    nameValue: string,
    preferenceNote = ''
  ) => {
    const eventId = generateEventId();
    const phoneSha256 = await sha256Hex(phoneDigits);
    const pixelFired = fireMetaPixelEvent({
      pixelId: targetLink.pixelId,
      eventName: targetLink.metaEventName,
      eventId,
      phoneDigits,
      linkTitle: targetLink.title,
      linkSlug: targetLink.slug,
    });

    const payload = {
      linkSlug: targetLink.slug,
      linkTitle: targetLink.title.slice(0, 120),
      ownerId: targetLink.ownerId,
      phoneNumber: phoneDigits,
      phoneSha256,
      leadName: nameValue.trim().slice(0, 100),
      destinationPhone: targetLink.destinationPhone,
      captureType,
      pixelId: targetLink.pixelId || '',
      metaEventName: targetLink.metaEventName || 'Lead',
      eventId,
      pixelFired,
      utmSource,
      utmMedium,
      utmCampaign,
      fbclid,
      exportedToMeta: false,
      notes: preferenceNote.slice(0, 300),
      createdAt: serverTimestamp(),
    };

    try {
      await withTimeout(addDoc(collection(db, 'redirects'), payload), 4000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg !== 'timeout') {
        handleFirestoreError(err, OperationType.CREATE, 'redirects');
      }
    }

    const composedMessage = buildComposedMessage(targetLink.defaultMessage, preferenceNote);
    const waUrl = buildWhatsAppUrl(
      targetLink.destinationPhone,
      composedMessage,
      captureType === 'lead_phone' ? phoneDigits : undefined,
      nameValue
    );

    const inIframe = window.self !== window.top;

    setRedirectState({
      done: true,
      waUrl,
      recordedPhone: phoneDigits,
      pixelFired,
      eventId,
    });

    if (!inIframe) {
      window.location.href = waUrl;
    }
  };

  useEffect(() => {
    if (
      link &&
      link.isActive &&
      link.captureMode === 'direct_redirect' &&
      !directExecutedRef.current
    ) {
      directExecutedRef.current = true;
      executeRedirectLog(link, link.destinationPhone, 'destination_direct', '').catch(
        (err) => console.error(err)
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link]);

  const handlePhoneChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormError('');
    if (countryCode === '55') {
      setPhoneInput(maskBrazilianPhoneInput(e.target.value));
    } else {
      setPhoneInput(digitsOnly(e.target.value).slice(0, 15));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!link || !link.isActive) return;

    const rawDigits = digitsOnly(phoneInput);
    const cleanedRaw =
      countryCode === '55' ? rawDigits.replace(/^0+/, '') : rawDigits;
    const fullDigits =
      cleanedRaw.startsWith(countryCode) && cleanedRaw.length >= 12
        ? cleanedRaw
        : `${countryCode}${cleanedRaw}`;

    if (!isValidPhoneDigits(fullDigits) || cleanedRaw.length < 8) {
      setFormError('Informe um número de WhatsApp válido com DDD.');
      return;
    }
    if (leadName.trim().length < 2) {
      setFormError('Informe seu nome para continuar.');
      return;
    }

    setSubmitting(true);
    setFormError('');
    try {
      await executeRedirectLog(
        link,
        fullDigits,
        'lead_phone',
        leadName,
        preferenceSummary
      );
    } catch {
      setFormError('Não foi possível registrar o contato. Tente novamente.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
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

  if (loadFailed && !link) {
    return (
      <div className="min-h-screen bg-[#09090B] flex items-center justify-center p-4 text-zinc-100">
        <div className="w-full max-w-md bg-[#121215] border border-amber-500/20 rounded-2xl p-8 text-center">
          <div className="w-12 h-12 rounded-full bg-amber-500/10 text-amber-400 flex items-center justify-center mx-auto mb-4">
            <MessageCircle className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-white mb-2">
            Conexão lenta ao carregar atendimento
          </h1>
          <p className="text-sm text-zinc-400 mb-6">
            Toque abaixo para tentar carregar novamente.
          </p>
          <button
            type="button"
            onClick={() => setRetryCount((c) => c + 1)}
            className="w-full h-11 inline-flex items-center justify-center gap-2 px-5 bg-amber-500 text-neutral-950 text-sm font-bold rounded-xl hover:bg-amber-400 transition-colors whitespace-nowrap"
          >
            Tentar novamente
          </button>
        </div>
      </div>
    );
  }

  if (notFound || !link || !link.isActive) {
    return (
      <div className="min-h-screen bg-[#09090B] flex items-center justify-center p-4 text-zinc-100">
        <div className="w-full max-w-md bg-[#121215] border border-amber-500/20 rounded-2xl p-8 text-center">
          <div className="w-12 h-12 rounded-full bg-amber-500/10 text-amber-400 flex items-center justify-center mx-auto mb-4">
            <MessageCircle className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-white mb-2">
            {link && !link.isActive ? 'Link temporariamente pausado' : 'Link não encontrado'}
          </h1>
          <p className="text-sm text-zinc-400 mb-6">
            {link && !link.isActive
              ? 'Este link de atendimento foi desativado pelo administrador.'
              : 'O endereço acessado não existe ou foi removido.'}
          </p>
          {onExitToDashboard && (
            <button
              type="button"
              onClick={onExitToDashboard}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-amber-500 text-neutral-950 text-sm font-bold rounded-lg hover:bg-amber-400 transition-colors whitespace-nowrap"
            >
              <ArrowLeft className="w-4 h-4" />
              Voltar ao painel
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#09090B] bg-[radial-gradient(ellipse_at_top,rgba(245,158,11,0.18),transparent_58%)] text-zinc-100 flex flex-col items-center justify-center p-4 sm:p-6">
      {onExitToDashboard ? (
        <div className="w-full max-w-md mb-4 flex items-center justify-between">
          <button
            type="button"
            onClick={onExitToDashboard}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-zinc-300 hover:text-amber-400 transition-colors whitespace-nowrap"
          >
            <ArrowLeft className="w-4 h-4" />
            Voltar ao painel
          </button>
          <span className="text-xs text-zinc-400">
            {isPreview ? 'Pré-visualização ativa' : 'Página pública'}
          </span>
        </div>
      ) : (
        onOpenAdminShortcut &&
        window.self !== window.top && (
          <div className="w-full max-w-md mb-4 flex items-center justify-end">
            <button
              type="button"
              onClick={onOpenAdminShortcut}
              className="text-xs font-medium text-zinc-400 hover:text-amber-400 transition-colors whitespace-nowrap"
            >
              Abrir Painel (/painel)
            </button>
          </div>
        )
      )}

      <main className="w-full max-w-md bg-[#121215] border border-amber-500/20 rounded-2xl p-6 sm:p-8 space-y-6">
        {/* Usado Fácil Brand Identity Header */}
        <div className="flex items-center gap-4 pb-5 border-b border-white/10">
          <div className="bg-black rounded-xl border border-amber-500/35 p-1.5 shrink-0">
            <UsadoFacilLogo variant="card" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="font-display text-lg font-bold text-white tracking-tight truncate">
                Usado Fácil
              </span>
              <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
            </div>
            <p className="text-xs text-zinc-300 mt-0.5 leading-snug">
              Veículos particulares e de lojas
            </p>
            <p className="inline-flex items-center gap-1 text-xs font-semibold text-amber-400 mt-1">
              <MapPin className="w-3 h-3 shrink-0" />
              <span>Paraíso do Tocantins - TO</span>
            </p>
          </div>
        </div>

        {/* Highlights */}
        <ul className="grid grid-cols-1 gap-2 text-xs text-zinc-200 pb-1">
          <li className="flex items-start gap-2">
            <Check className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span>Classificados de veículos em Paraíso do Tocantins - TO</span>
          </li>
          <li className="flex items-start gap-2">
            <Check className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span>Carros e motos de particulares e lojas parceiras</span>
          </li>
          <li className="flex items-start gap-2">
            <Check className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span>Compra, venda e troca · Atendimento direto via WhatsApp</span>
          </li>
        </ul>

        {link.captureMode === 'direct_redirect' ? (
          <div className="space-y-4 py-2">
            <h1 className="text-2xl font-bold text-white leading-tight text-balance">
              {link.title}
            </h1>
            {link.subtitle && (
              <p className="text-sm text-zinc-300 leading-relaxed">{link.subtitle}</p>
            )}
            <div className="pt-2 space-y-3">
              <p className="text-sm text-amber-400 font-medium">
                {redirectState?.done && window.self !== window.top
                  ? 'Registro concluído! Clique abaixo para abrir o WhatsApp em uma nova aba.'
                  : 'Conectando ao WhatsApp da Usado Fácil...'}
              </p>
              {redirectState?.done && (
                <a
                  href={redirectState.waUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full h-12 inline-flex items-center justify-center gap-2 px-5 bg-gradient-to-r from-amber-500 via-amber-400 to-yellow-500 text-neutral-950 text-sm font-bold rounded-xl hover:from-amber-400 hover:to-yellow-400 transition-colors whitespace-nowrap"
                >
                  Abrir conversa no WhatsApp
                  <ExternalLink className="w-4 h-4" />
                </a>
              )}
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-white leading-tight text-balance">
                {link.title}
              </h1>
              {link.subtitle && (
                <p className="text-sm text-zinc-300 mt-1.5 leading-relaxed">
                  {link.subtitle}
                </p>
              )}
            </div>

            <div className="space-y-3.5 pt-1">
              <div>
                <label
                  htmlFor="lead-whatsapp"
                  className="block text-xs font-semibold text-zinc-200 mb-1.5"
                >
                  Seu WhatsApp (com DDD)
                </label>
                <div className="flex gap-2">
                  <select
                    aria-label="Código do país"
                    value={countryCode}
                    onChange={(e) => {
                      setCountryCode(e.target.value);
                      setPhoneInput('');
                    }}
                    className="h-12 px-2.5 bg-[#09090B] border border-white/15 rounded-xl text-sm font-mono text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-400 focus:border-amber-400 shrink-0"
                  >
                    {COUNTRY_CODES.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <div className="relative flex-1">
                    <Phone className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="lead-whatsapp"
                      type="tel"
                      inputMode="numeric"
                      autoComplete="tel-national"
                      required
                      placeholder={countryCode === '55' ? '(63) 99999-9999' : '999999999'}
                      value={phoneInput}
                      onChange={handlePhoneChange}
                      className="w-full h-12 pl-10 pr-3.5 bg-[#09090B] border border-white/15 rounded-xl text-sm font-mono tabular-nums text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-amber-400 focus:border-amber-400"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label
                  htmlFor="lead-name"
                  className="block text-xs font-semibold text-zinc-200 mb-1.5"
                >
                  Seu nome
                </label>
                <input
                  id="lead-name"
                  type="text"
                  required
                  minLength={2}
                  maxLength={100}
                  placeholder="Ex: João Silva"
                  value={leadName}
                  onChange={(e) => {
                    setFormError('');
                    setLeadName(e.target.value);
                  }}
                  className="w-full h-11 px-3.5 bg-[#09090B] border border-white/15 rounded-xl text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-amber-400 focus:border-amber-400"
                />
              </div>

              <div className="space-y-3 pt-1">
                <div>
                  <p className="block text-xs font-semibold text-zinc-200 mb-2">
                    O que você procura hoje?
                  </p>
                  <div className="grid grid-cols-2 gap-2 p-1 bg-[#09090B] border border-white/10 rounded-xl">
                    <button
                      type="button"
                      onClick={() => {
                        setFormError('');
                        setVehicleType('carro');
                      }}
                      className={`h-11 inline-flex items-center justify-center gap-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap ${
                        vehicleType === 'carro'
                          ? 'bg-amber-500 text-neutral-950'
                          : 'text-zinc-300 hover:text-white hover:bg-white/5'
                      }`}
                    >
                      <Car className="w-4 h-4 shrink-0" />
                      Carro
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setFormError('');
                        setVehicleType('moto');
                      }}
                      className={`h-11 inline-flex items-center justify-center gap-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap ${
                        vehicleType === 'moto'
                          ? 'bg-amber-500 text-neutral-950'
                          : 'text-zinc-300 hover:text-white hover:bg-white/5'
                      }`}
                    >
                      <Bike className="w-4 h-4 shrink-0" />
                      Moto
                    </button>
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-[#09090B] border border-white/10 space-y-2.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <label
                      htmlFor="lead-budget"
                      className="text-xs font-semibold text-zinc-200"
                    >
                      Valor desejado ({vehicleType === 'carro' ? 'Carro' : 'Moto'})
                    </label>
                    <span className="font-mono tabular-nums text-base font-bold text-amber-400">
                      Até {formatBrl(activeBudget)}
                    </span>
                  </div>

                  <input
                    id="lead-budget"
                    type="range"
                    min={activeBudgetConfig.min}
                    max={activeBudgetConfig.max}
                    step={activeBudgetConfig.step}
                    value={activeBudget}
                    onChange={(e) => {
                      const nextVal = Number(e.target.value);
                      if (vehicleType === 'carro') {
                        setCarBudget(nextVal);
                      } else {
                        setMotoBudget(nextVal);
                      }
                    }}
                    className="w-full h-2.5 rounded-lg cursor-pointer bg-zinc-800 accent-amber-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                  />

                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-zinc-400">
                    <span>{activeBudgetConfig.minLabel}</span>
                    <span>{activeBudgetConfig.maxLabel}</span>
                  </div>
                </div>
              </div>
            </div>

            <p className="text-xs text-zinc-400 leading-relaxed whitespace-pre-line">
              Mensagem automática:{' '}
              <span className="text-zinc-200">
                “{buildComposedMessage(link.defaultMessage, preferenceSummary)}”
              </span>
            </p>

            {formError && (
              <p role="alert" className="text-xs font-medium text-red-400">
                {formError}
              </p>
            )}

            {redirectState?.done ? (
              <div className="space-y-2.5">
                <p className="text-xs font-medium text-amber-400 leading-relaxed">
                  {window.self !== window.top
                    ? 'Contato salvo! Na pré-visualização, o navegador bloqueia redirecionamento automático dentro do quadro — clique abaixo para abrir o WhatsApp:'
                    : 'Contato salvo! Abrindo seu WhatsApp... Caso não redirecione automaticamente, toque no botão abaixo:'}
                </p>
                <a
                  href={redirectState.waUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full h-12 inline-flex items-center justify-center gap-2 px-5 bg-gradient-to-r from-amber-500 via-amber-400 to-yellow-500 text-neutral-950 text-sm font-bold rounded-xl hover:from-amber-400 hover:to-yellow-400 transition-colors whitespace-nowrap"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>Abrir conversa no WhatsApp</span>
                  <ExternalLink className="w-4 h-4" />
                </a>
                <button
                  type="button"
                  onClick={() => setRedirectState(null)}
                  className="w-full py-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-200 transition-colors"
                >
                  Alterar dados e enviar novamente
                </button>
              </div>
            ) : (
              <button
                type="submit"
                disabled={submitting}
                className="w-full h-12 inline-flex items-center justify-center gap-2 px-5 bg-gradient-to-r from-amber-500 via-amber-400 to-yellow-500 text-neutral-950 text-sm font-bold rounded-xl hover:from-amber-400 hover:to-yellow-400 disabled:opacity-60 transition-colors whitespace-nowrap"
              >
                <MessageCircle className="w-4 h-4" />
                {submitting
                  ? 'Registrando e abrindo WhatsApp...'
                  : link.buttonText || 'Continuar para o WhatsApp'}
                <ArrowRight className="w-4 h-4" />
              </button>
            )}

            <div className="flex items-center justify-between text-xs text-zinc-500 pt-1">
              <span className="inline-flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-amber-500/80" />
                <span>WhatsApp oficial</span>
              </span>
              <span className="font-mono text-zinc-400">
                {formatPhoneDisplay(link.destinationPhone)}
              </span>
            </div>
          </form>
        )}
      </main>
    </div>
  );
};
