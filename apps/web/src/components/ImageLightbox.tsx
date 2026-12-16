import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Download, ExternalLink, X } from 'lucide-react';

interface ImageLightboxProps {
  src: string;
  alt?: string;
  downloadUrl?: string;
  onClose: () => void;
}

export function ImageLightbox({ src, alt, downloadUrl, onClose }: ImageLightboxProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  const content = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={alt ? `Image preview: ${alt}` : 'Image preview'}
      className="fixed inset-0 z-[90] flex h-dvh w-screen flex-col items-center justify-center bg-black/85 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="mb-3 flex w-full max-w-[1000px] items-center justify-between gap-3">
        <span className="truncate font-mono-tabular text-[12.5px] text-[#CFCFCF]">
          {alt || 'Image preview'}
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <a
            href={src}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-full border border-[rgba(255,255,255,0.14)] bg-[#1A1A1A] px-3 py-1.5 text-[12px] text-[#E4E4E4] transition-colors hover:bg-[#262626]"
          >
            <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.6} />
            <span>Open</span>
          </a>
          <a
            href={downloadUrl ?? src}
            download={alt || true}
            className="inline-flex items-center gap-1.5 rounded-full border border-[rgba(255,255,255,0.14)] bg-[#1A1A1A] px-3 py-1.5 text-[12px] text-[#E4E4E4] transition-colors hover:bg-[#262626]"
          >
            <Download className="h-3.5 w-3.5" strokeWidth={1.6} />
            <span>Download</span>
          </a>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-[rgba(255,255,255,0.14)] bg-[#1A1A1A] text-[#CFCFCF] transition-colors hover:bg-[#262626] hover:text-white"
          >
            <X className="h-4 w-4" strokeWidth={1.7} />
          </button>
        </div>
      </div>

      <img
        src={src}
        alt={alt || 'Preview'}
        className="max-h-[84dvh] max-w-[94vw] rounded-[12px] border border-[rgba(255,255,255,0.12)] bg-[#0D0D0D] object-contain shadow-2xl"
      />
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}
