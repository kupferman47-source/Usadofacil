import React, { useState } from 'react';
import { Car } from 'lucide-react';

interface UsadoFacilLogoProps {
  variant?: 'card' | 'sidebar' | 'hero';
  className?: string;
}

export const UsadoFacilLogo: React.FC<UsadoFacilLogoProps> = ({
  variant = 'card',
  className = '',
}) => {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div
        className={`inline-flex items-center justify-center gap-2 rounded-xl bg-neutral-950 border border-amber-500/40 px-3 py-2 text-amber-400 font-display font-bold tracking-tight ${className}`}
      >
        <Car className="w-5 h-5 shrink-0" />
        <span className="whitespace-nowrap">
          <span className="text-amber-400">USADO</span>{' '}
          <span className="text-zinc-100">FÁCIL</span>
        </span>
      </div>
    );
  }

  const sizeClass =
    variant === 'sidebar'
      ? 'h-10 w-auto max-w-[140px] object-contain rounded-lg'
      : variant === 'hero'
        ? 'h-24 sm:h-28 w-auto object-contain rounded-xl'
        : 'h-16 sm:h-[72px] w-auto object-contain rounded-xl';

  return (
    <img
      src="/assets/usado-facil-logo.png"
      alt="Logo Usado Fácil"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`${sizeClass} shrink-0 select-none ${className}`}
    />
  );
};
