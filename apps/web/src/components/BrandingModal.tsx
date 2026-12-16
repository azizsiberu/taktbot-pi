import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { Check, Palette, RotateCcw, Upload, X } from 'lucide-react';
import {
  BRANDING_ICON_PRESETS,
  DEFAULT_APP_NAME,
  type AppBranding,
} from '@takt/shared';
import { api } from '../lib/api';
import { DefaultTaktMark } from './TaktLogo';

interface BrandingModalProps {
  branding: AppBranding;
  onClose: () => void;
  onUpdated: (next: AppBranding) => void;
}

async function rasterizeToPngBlob(sourceUrl: string, size: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(img, 0, 0, size, size);
        canvas.toBlob((blob) => resolve(blob), 'image/png');
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = sourceUrl;
  });
}

export function BrandingModal({ branding, onClose, onUpdated }: BrandingModalProps) {
  const [appName, setAppName] = useState(branding.appName);
  const [iconType, setIconType] = useState<'default' | 'preset' | 'custom'>(branding.iconType);
  const [presetId, setPresetId] = useState<string | null>(branding.presetId);
  const [customPreviewUrl, setCustomPreviewUrl] = useState<string | null>(
    branding.iconType === 'custom' ? branding.faviconUrl : null
  );
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, saving]);

  useEffect(() => {
    return () => {
      if (customPreviewUrl && customPreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(customPreviewUrl);
      }
    };
  }, [customPreviewUrl]);

  const selectedPreset =
    iconType === 'preset'
      ? BRANDING_ICON_PRESETS.find((p) => p.id === presetId) ?? null
      : null;

  const displayName = appName.trim() || DEFAULT_APP_NAME;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);

    if (file.size > 2 * 1024 * 1024) {
      setError('Maximum favicon size is 2 MB');
      e.target.value = '';
      return;
    }

    if (customPreviewUrl && customPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(customPreviewUrl);
    }

    const blobUrl = URL.createObjectURL(file);
    setPendingFile(file);
    setCustomPreviewUrl(blobUrl);
    setIconType('custom');
    setPresetId(null);
    e.target.value = '';
  };

  const handleReset = () => {
    setError(null);
    setAppName(DEFAULT_APP_NAME);
    setIconType('default');
    setPresetId(null);
    setPendingFile(null);
    if (customPreviewUrl && customPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(customPreviewUrl);
    }
    setCustomPreviewUrl(null);
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      let latest = branding;

      if (iconType === 'custom' && pendingFile) {
        latest = await api.uploadBrandingFavicon(pendingFile);
        if (displayName !== latest.appName) {
          latest = await api.updateBranding({ appName: displayName });
        }
      } else if (iconType === 'custom') {
        latest = await api.updateBranding({ appName: displayName });
      } else if (iconType === 'preset' && presetId) {
        latest = await api.updateBranding({
          appName: displayName,
          iconType: 'preset',
          presetId,
        });
      } else {
        latest = await api.updateBranding({
          appName: displayName,
          iconType: 'default',
          presetId: null,
        });
      }

      // Generate PNG 192x192 & 512x512 via browser <canvas> for Android/iOS PWA Home Screen
      const rasterSource =
        iconType === 'preset' && selectedPreset
          ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(selectedPreset.svg)}`
          : iconType === 'custom' && customPreviewUrl
            ? customPreviewUrl
            : null;

      if (rasterSource) {
        const [blob192, blob512] = await Promise.all([
          rasterizeToPngBlob(rasterSource, 192),
          rasterizeToPngBlob(rasterSource, 512),
        ]);
        if (blob192 && blob512) {
          latest = await api.uploadBrandingPwaIcons(blob192, blob512);
        }
      }

      onUpdated(latest);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save branding');
    } finally {
      setSaving(false);
    }
  };

  const renderPreviewIcon = (size: number) => {
    if (iconType === 'custom' && customPreviewUrl) {
      return (
        <img
          src={customPreviewUrl}
          alt={displayName}
          style={{ width: size, height: size }}
          className="shrink-0 rounded-[4px] object-cover"
        />
      );
    }
    if (selectedPreset) {
      return (
        <span
          style={{ width: size, height: size }}
          className="inline-block shrink-0"
          dangerouslySetInnerHTML={{ __html: selectedPreset.svg }}
        />
      );
    }
    return <DefaultTaktMark size={size} />;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay-backdrop)] p-4 backdrop-blur-[2px]">
      <div className="fixed inset-0" onClick={() => !saving && onClose()} />
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 8 }}
        transition={{ duration: 0.16 }}
        className="relative z-10 flex max-h-[90vh] w-full max-w-[600px] flex-col overflow-hidden rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-[16px] bg-[var(--bg-hover)] text-[var(--accent-primary)]">
              <Palette className="h-4 w-4" strokeWidth={1.7} />
            </div>
            <div>
              <h2 className="font-display text-[15.5px] font-semibold text-[var(--text-primary)]">
                Workspace Branding
              </h2>
              <p className="text-[12px] text-[var(--text-secondary)]">
                Customize app name, browser tab title, and workspace favicon
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close branding modal"
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Live Preview Strip */}
          <div className="rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3.5">
            <div className="mb-2.5 flex items-center justify-between text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--text-muted)]">
              <span>Live Preview</span>
              <span className="font-mono-tabular text-[10.5px] normal-case text-[var(--text-secondary)]">
                {iconType === 'custom'
                  ? 'Custom Favicon'
                  : selectedPreset
                    ? selectedPreset.name
                    : 'Default Takt'}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Browser Tab Mockup */}
              <div className="inline-flex max-w-full items-center gap-2 rounded-t-[8px] border border-b-0 border-[var(--border-hairline)] bg-[var(--bg-hover)] px-3 py-1.5 text-[12px] text-[var(--text-primary)]">
                {renderPreviewIcon(16)}
                <span className="max-w-[200px] truncate font-medium">
                  {displayName} - Multi-Bot Agent Workspace
                </span>
                <span className="ml-1 text-[#707070]">×</span>
              </div>

              {/* Sidebar Header Mockup */}
              <div className="inline-flex items-center gap-2 rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5">
                {renderPreviewIcon(20)}
                <span className="font-display text-[15px] font-semibold tracking-[-0.03em] text-[var(--text-primary)]">
                  {displayName}
                </span>
              </div>
            </div>
          </div>

          {/* App Name */}
          <div>
            <label className="mb-1.5 block font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-secondary)]">
              Application Name
            </label>
            <input
              type="text"
              value={appName}
              onChange={(e) => setAppName(e.target.value)}
              maxLength={40}
              placeholder="Takt"
              className="w-full rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-[13.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>

          {/* Favicon Picker */}
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <label className="font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                Favicon &amp; Logo (12 Presets + Upload)
              </label>
              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/svg+xml,image/x-icon,image/vnd.microsoft.icon,image/webp,image/jpeg"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-hover)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-active)]"
                >
                  <Upload className="h-3.5 w-3.5 text-[var(--accent-primary)]" strokeWidth={1.7} />
                  <span>Upload Image</span>
                </button>
              </div>
            </div>

            {/* Grid: Default + Custom (if uploaded) + 12 Google Cute Presets */}
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
              {/* Default Takt Option */}
              <button
                type="button"
                onClick={() => {
                  setIconType('default');
                  setPresetId(null);
                  setPendingFile(null);
                }}
                className={`relative flex flex-col items-center gap-1.5 rounded-[12px] border p-2.5 text-center transition-all ${
                  iconType === 'default'
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] ring-1 ring-[var(--accent-primary)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-panel)] hover:border-[var(--border-strong)]'
                }`}
              >
                {iconType === 'default' && (
                  <span className="absolute top-1.5 right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent-primary)] text-white">
                    <Check className="h-2.5 w-2.5" strokeWidth={2.5} />
                  </span>
                )}
                <div className="flex h-11 w-11 items-center justify-center">
                  <DefaultTaktMark size={44} />
                </div>
                <div className="leading-tight">
                  <div className="text-[11.5px] font-semibold text-[var(--text-primary)]">Default</div>
                  <div className="text-[10px] text-[#808080]">Takt Classic</div>
                </div>
              </button>

              {/* Custom Uploaded Option (if present) */}
              {customPreviewUrl && (
                <button
                  type="button"
                  onClick={() => {
                    setIconType('custom');
                    setPresetId(null);
                  }}
                  className={`relative flex flex-col items-center gap-1.5 rounded-[12px] border p-2.5 text-center transition-all ${
                    iconType === 'custom'
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] ring-1 ring-[var(--accent-primary)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-panel)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  {iconType === 'custom' && (
                    <span className="absolute top-1.5 right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent-primary)] text-white">
                      <Check className="h-2.5 w-2.5" strokeWidth={2.5} />
                    </span>
                  )}
                  <img
                    src={customPreviewUrl}
                    alt="Custom favicon"
                    className="h-11 w-11 rounded-[16px] object-cover"
                  />
                  <div className="leading-tight">
                    <div className="text-[11.5px] font-semibold text-[var(--text-primary)]">Custom</div>
                    <div className="text-[10px] text-[#808080]">Upload</div>
                  </div>
                </button>
              )}

              {/* 12 Cute Google-Style Presets */}
              {BRANDING_ICON_PRESETS.map((preset) => {
                const active = iconType === 'preset' && presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      setIconType('preset');
                      setPresetId(preset.id);
                      setPendingFile(null);
                    }}
                    className={`relative flex flex-col items-center gap-1.5 rounded-[12px] border p-2.5 text-center transition-all ${
                      active
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] ring-1 ring-[var(--accent-primary)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-panel)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    {active && (
                      <span className="absolute top-1.5 right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent-primary)] text-white">
                        <Check className="h-2.5 w-2.5" strokeWidth={2.5} />
                      </span>
                    )}
                    <span
                      className="inline-block h-11 w-11"
                      dangerouslySetInnerHTML={{ __html: preset.svg }}
                    />
                    <div className="leading-tight">
                      <div className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                        {preset.name}
                      </div>
                      <div className="text-[10px] text-[#808080]">{preset.tag}</div>
                    </div>
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-[11px] text-[var(--text-muted)]">
              Supported formats: PNG, SVG, ICO, WebP, or JPG (max. 2 MB).
            </p>
          </div>

          {error && (
            <div className="rounded-[14px] border border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] px-3 py-2 text-[12px] text-[var(--accent-danger)]">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-[var(--border-hairline)] px-5 py-3.5">
          <button
            type="button"
            onClick={handleReset}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-[14px] px-2.5 py-1.5 text-[12.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.7} />
            <span>Reset Default</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-hover)] px-3.5 py-2 text-[13px] font-medium text-[#D6D6D6] transition-colors hover:bg-[var(--bg-active)] disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving}
              className="rounded-[14px] bg-[var(--accent-primary)] px-4 py-2 text-[13px] font-medium text-white transition-colors hover:bg-[#5390F5] disabled:opacity-40"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
