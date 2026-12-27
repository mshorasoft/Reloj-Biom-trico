import { useState } from 'react';
import { Download, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'inline' | 'panel';
}

export function PWAInstallButton({ variant = 'inline' }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    if (variant === 'panel') {
      return (
        <p className="text-sm font-medium text-[#15803D]">
          Instalada en este equipo (ejecutándose como app independiente).
        </p>
      );
    }
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={`inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]/40 ${
          variant === 'panel'
            ? 'bg-[#1D4ED8] px-4 py-2 text-sm text-white hover:bg-[#1E40AF]'
            : 'border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs text-[#0F172A] hover:bg-[#F8FAFC]'
        }`}
      >
        <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Instalar app
      </button>
    );
  }

  if (isIOS || variant === 'panel') {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowGuide(true)}
          className={`inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]/40 ${
            variant === 'panel'
              ? 'border border-[#CBD5E1] bg-white px-4 py-2 text-sm text-[#0F172A] hover:bg-[#F8FAFC]'
              : 'border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs text-[#0F172A] hover:bg-[#F8FAFC]'
          }`}
        >
          <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {isIOS ? 'Cómo instalar en iOS' : 'Cómo instalar en PC'}
        </button>

        {showGuide && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/45 p-4 backdrop-blur-[2px]"
            role="dialog"
            aria-modal="true"
            aria-labelledby="pwa-guide-title"
          >
            <div className="w-full max-w-md rounded-2xl border border-[#E2E8F0] bg-white p-6 shadow-2xl">
              <div className="flex items-center justify-between">
                <h2 id="pwa-guide-title" className="text-lg font-semibold text-[#0F172A]">
                  {isIOS ? 'Instalar en iPhone / iPad' : 'Instalar en PC (Chrome / Edge)'}
                </h2>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="rounded-lg p-1.5 text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                  aria-label="Cerrar"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              {isIOS ? (
                <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-relaxed text-[#475569]">
                  <li>Tocá el botón <strong>Compartir</strong> en la barra inferior de Safari.</li>
                  <li>Elegí <strong>Agregar a inicio</strong> y confirmá con <strong>Agregar</strong>.</li>
                </ol>
              ) : (
                <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-relaxed text-[#475569]">
                  <li>Abrí la URL publicada directamente en <strong>Chrome</strong> o <strong>Edge</strong> (fuera del editor).</li>
                  <li>Hacé clic en el ícono de <strong>Instalar</strong> en la barra de direcciones o en el botón <strong>Instalar app</strong>.</li>
                  <li>Una vez abierta por primera vez, el reconocimiento facial y los registros quedan guardados en caché para abrir <strong>sin internet</strong>.</li>
                </ol>
              )}
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="mt-5 w-full rounded-lg bg-[#0F172A] py-2 text-sm font-medium text-white hover:bg-[#1E293B]"
              >
                Entendido
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
