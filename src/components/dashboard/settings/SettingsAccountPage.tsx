import React, { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Camera, Check, Loader2, Sparkles, Trash2, X } from 'lucide-react';
import { MavlyButton } from '../../MavlyButton';
import { UserAvatar } from '../../UserAvatar';
import { AvatarPickerModal } from './AvatarPickerModal';
import { useAuth } from '../../../context/AuthContext';
import {
  AccountApiError,
  updateAccountProfile,
  uploadAccountAvatar,
} from '../../../services/accountApi';
import type { MavlyAvatarItem } from '../../../lib/avatarCatalog';
import type { AccountProfileState } from '../dashboardData';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

interface PendingUploadCrop {
  file: File;
  objectUrl: string;
  fileName: string;
  contentType: string;
  zoom: number;
}

interface SettingsAccountPageProps {
  profile: AccountProfileState;
  onUpdateProfile: (next: Partial<AccountProfileState>) => void;
}

function computeInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'M';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

async function renderSquareCroppedImage(
  objectUrl: string,
  contentType: string,
  zoom: number
): Promise<Blob> {
  const img = new Image();
  img.src = objectUrl;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Could not decode selected image.'));
  });

  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is not available.');

  const baseSide = Math.min(img.naturalWidth, img.naturalHeight);
  const cropSide = baseSide / Math.max(1, zoom);
  const sx = Math.max(0, (img.naturalWidth - cropSide) / 2);
  const sy = Math.max(0, (img.naturalHeight - cropSide) / 2);

  ctx.drawImage(img, sx, sy, cropSide, cropSide, 0, 0, size, size);

  const outputMime =
    contentType === 'image/png' || contentType === 'image/webp'
      ? contentType
      : 'image/jpeg';

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Could not prepare image for upload.'));
          return;
        }
        resolve(blob);
      },
      outputMime,
      0.92
    );
  });
}

export const SettingsAccountPage: React.FC<SettingsAccountPageProps> = ({
  profile,
  onUpdateProfile,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const { accessToken } = useAuth();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [draftName, setDraftName] = useState(profile.name);
  const [draftAvatarUrl, setDraftAvatarUrl] = useState<string | null>(
    profile.avatarDataUrl
  );
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  // Preset avatar modal state
  const [avatarModalOpen, setAvatarModalOpen] = useState(false);
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetSaveError, setPresetSaveError] = useState<string | null>(null);

  // Custom photo upload crop/preview modal state
  const [pendingUpload, setPendingUpload] = useState<PendingUploadCrop | null>(
    null
  );
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);

  // Local UI preferences (frontend-only demonstration)
  const [showShortcutHints, setShowShortcutHints] = useState(true);
  const [compactSidebarDefault, setCompactSidebarDefault] = useState(false);

  useEffect(() => {
    setDraftName(profile.name);
    setDraftAvatarUrl(profile.avatarDataUrl);
  }, [profile.name, profile.avatarDataUrl]);

  useEffect(() => {
    return () => {
      if (pendingUpload?.objectUrl) {
        URL.revokeObjectURL(pendingUpload.objectUrl);
      }
    };
  }, [pendingUpload?.objectUrl]);

  const hasUnsavedChanges =
    draftName.trim() !== profile.name ||
    draftAvatarUrl !== profile.avatarDataUrl;

  const previewInitials = computeInitials(draftName || profile.name);

  const currentPresetAvatarId =
    profile.avatarDataUrl?.startsWith('/mavly-avatars-100-svg/')
      ? profile.avatarDataUrl
          .split('/')
          .pop()
          ?.replace(/\.svg$/i, '')
          .replace(/^mavly-avatar-/, '') ?? null
      : null;

  const handleSelectPhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
      setPhotoError('Please choose a JPG, JPEG, PNG, or WebP image file.');
      return;
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      setPhotoError('Please choose an image smaller than 5 MB.');
      return;
    }

    setPhotoError(null);
    setSavedNotice(null);

    if (pendingUpload?.objectUrl) {
      URL.revokeObjectURL(pendingUpload.objectUrl);
    }

    const objectUrl = URL.createObjectURL(file);
    setPendingUpload({
      file,
      objectUrl,
      fileName: file.name,
      contentType: file.type,
      zoom: 1,
    });
  };

  const handleCancelUpload = () => {
    if (uploadingPhoto) return;
    if (pendingUpload?.objectUrl) {
      URL.revokeObjectURL(pendingUpload.objectUrl);
    }
    setPendingUpload(null);
    setUploadProgress(0);
  };

  const handleSaveUpload = async () => {
    if (!pendingUpload || uploadingPhoto) return;
    if (!accessToken) {
      setPhotoError('Sign in to upload a profile photo.');
      return;
    }

    setUploadingPhoto(true);
    setUploadProgress(5);
    setPhotoError(null);
    try {
      const croppedBlob = await renderSquareCroppedImage(
        pendingUpload.objectUrl,
        pendingUpload.contentType,
        pendingUpload.zoom
      );
      if (croppedBlob.size > MAX_UPLOAD_BYTES) {
        setPhotoError('Processed image exceeds the 5 MB upload limit.');
        setUploadingPhoto(false);
        return;
      }

      const updated = await uploadAccountAvatar(
        accessToken,
        croppedBlob,
        croppedBlob.type || pendingUpload.contentType,
        (pct) => setUploadProgress(pct)
      );

      setDraftAvatarUrl(updated.avatarUrl);
      onUpdateProfile({
        name: updated.fullName,
        initials: computeInitials(updated.fullName),
        avatarDataUrl: updated.avatarUrl,
      });
      URL.revokeObjectURL(pendingUpload.objectUrl);
      setPendingUpload(null);
      setUploadProgress(0);
      setSavedNotice('Profile photo uploaded');
    } catch (err) {
      setPhotoError(
        err instanceof AccountApiError || err instanceof Error
          ? err.message
          : 'Could not upload profile photo. Please try again.'
      );
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleSavePresetAvatar = async (avatar: MavlyAvatarItem) => {
    if (savingPreset) return;
    if (!accessToken) {
      setPresetSaveError('Sign in to save your avatar.');
      return;
    }

    setSavingPreset(true);
    setPresetSaveError(null);
    setPhotoError(null);
    try {
      const updated = await updateAccountProfile(accessToken, {
        avatarType: 'preset',
        avatarId: avatar.id,
      });
      setDraftAvatarUrl(updated.avatarUrl);
      onUpdateProfile({
        name: updated.fullName,
        initials: computeInitials(updated.fullName),
        avatarDataUrl: updated.avatarUrl,
      });
      setAvatarModalOpen(false);
      setSavedNotice('Avatar updated');
    } catch (err) {
      setPresetSaveError(
        err instanceof AccountApiError || err instanceof Error
          ? err.message
          : 'Could not save avatar. Please try again.'
      );
    } finally {
      setSavingPreset(false);
    }
  };

  const handleRemovePhoto = async () => {
    if (savingProfile) return;
    setPhotoError(null);
    setSavedNotice(null);

    if (!accessToken) {
      setDraftAvatarUrl(null);
      onUpdateProfile({ avatarDataUrl: null });
      return;
    }

    setSavingProfile(true);
    try {
      const updated = await updateAccountProfile(accessToken, {
        avatarType: 'default',
      });
      setDraftAvatarUrl(updated.avatarUrl);
      onUpdateProfile({
        name: updated.fullName,
        initials: computeInitials(updated.fullName),
        avatarDataUrl: null,
      });
      setSavedNotice('Profile photo removed');
    } catch (err) {
      setPhotoError(
        err instanceof AccountApiError || err instanceof Error
          ? err.message
          : 'Could not remove profile photo.'
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSavePreview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingProfile) return;
    const cleanedName = draftName.trim() || profile.name;
    setDraftName(cleanedName);
    setPhotoError(null);

    if (!accessToken) {
      onUpdateProfile({
        name: cleanedName,
        initials: computeInitials(cleanedName),
        avatarDataUrl: draftAvatarUrl,
      });
      setSavedNotice('Profile updated');
      return;
    }

    setSavingProfile(true);
    try {
      const updated = await updateAccountProfile(accessToken, {
        fullName: cleanedName,
      });
      onUpdateProfile({
        name: updated.fullName,
        initials: computeInitials(updated.fullName),
        avatarDataUrl: updated.avatarUrl,
      });
      setSavedNotice('Profile updated');
    } catch (err) {
      setPhotoError(
        err instanceof AccountApiError || err instanceof Error
          ? err.message
          : 'Could not save profile changes.'
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const handleResetDraft = () => {
    setDraftName(profile.name);
    setDraftAvatarUrl(profile.avatarDataUrl);
    setPhotoError(null);
    setSavedNotice(null);
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div>
        <h1 className="text-[22px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--color-text-primary)] sm:text-[25px]">
          Account Settings
        </h1>
        <p className="mt-1.5 text-[14.5px] text-[var(--color-text-secondary)]">
          Manage your personal information and profile preferences.
        </p>
      </div>

      {/* Profile Details Card */}
      <motion.section
        aria-labelledby="profile-details-heading"
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.28, ease: easeMinimal }}
        className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 sm:p-7"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-divider)] pb-4">
          <div>
            <h2
              id="profile-details-heading"
              className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]"
            >
              Profile Details
            </h2>
            <p className="mt-0.5 text-[13px] text-[var(--color-text-muted)]">
              Changes remain local to your browser session in this frontend preview.
            </p>
          </div>

          {hasUnsavedChanges ? (
            <span className="rounded-md bg-[var(--color-accent-tint)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-accent)]">
              Unsaved changes
            </span>
          ) : savedNotice ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-[var(--color-accent-tint)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-accent)]">
              <Check className="h-3 w-3" strokeWidth={2.2} />
              <span>{savedNotice}</span>
            </span>
          ) : null}
        </div>

        <form onSubmit={handleSavePreview} className="mt-6 space-y-6">
          {/* Avatar Row */}
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-4">
              <UserAvatar
                src={draftAvatarUrl}
                name={draftName || profile.name}
                initials={previewInitials}
                className="h-16 w-16 rounded-full border border-[var(--color-border-strong)] object-cover"
                fallbackClassName="flex h-16 w-16 shrink-0 items-center justify-center rounded-full border border-[var(--color-border)] bg-[var(--color-accent-tint)] text-[18px] font-semibold text-[var(--color-text-primary)]"
              />

              <div>
                <p className="text-[14px] font-medium text-[var(--color-text-primary)]">
                  Profile Photo
                </p>
                <p className="mt-0.5 text-[12.5px] text-[var(--color-text-muted)]">
                  Upload a JPG, PNG, or WebP photo (max 5 MB) or choose a Mavly avatar.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                onChange={handleSelectPhoto}
                className="sr-only"
                aria-label="Choose profile photo"
              />
              <MavlyButton
                type="button"
                variant="secondary"
                size="sm"
                disabled={uploadingPhoto || savingProfile}
                onClick={() => fileInputRef.current?.click()}
              >
                <Camera className="h-3.5 w-3.5" strokeWidth={1.85} />
                <span>Change Photo</span>
              </MavlyButton>

              <MavlyButton
                type="button"
                variant="secondary"
                size="sm"
                disabled={uploadingPhoto || savingProfile}
                onClick={() => {
                  setPresetSaveError(null);
                  setAvatarModalOpen(true);
                }}
              >
                <Sparkles className="h-3.5 w-3.5" strokeWidth={1.85} />
                <span>Avatars</span>
              </MavlyButton>

              <button
                type="button"
                disabled={!draftAvatarUrl || savingProfile || uploadingPhoto}
                onClick={() => void handleRemovePhoto()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-[13px] font-medium text-[var(--color-text-muted)] transition-colors duration-150 hover:border-[var(--color-accent)]/45 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.8} />
                <span>Remove Photo</span>
              </button>
            </div>
          </div>

          {photoError && (
            <p role="alert" className="text-[12.5px] font-medium text-[var(--color-accent)]">
              {photoError}
            </p>
          )}

          {/* Form Inputs */}
          <div className="grid grid-cols-1 gap-5 border-t border-[var(--color-divider)] pt-6 sm:grid-cols-2">
            <div>
              <label
                htmlFor="account-full-name"
                className="block text-[13px] font-medium text-[var(--color-text-primary)]"
              >
                Full Name
              </label>
              <input
                id="account-full-name"
                type="text"
                value={draftName}
                onChange={(e) => {
                  setDraftName(e.target.value);
                  setSavedNotice(null);
                }}
                placeholder="Enter your name"
                className="mt-2 h-11 w-full rounded-xl border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3.5 text-[14px] text-[var(--color-text-primary)] transition-colors duration-150 focus:border-[var(--color-accent)] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="account-email-address"
                className="block text-[13px] font-medium text-[var(--color-text-primary)]"
              >
                Email Address
              </label>
              <input
                id="account-email-address"
                type="email"
                readOnly
                value={profile.email}
                className="mt-2 h-11 w-full cursor-default rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] px-3.5 text-[14px] text-[var(--color-text-muted)] focus:outline-none"
              />
              <p className="mt-1.5 text-[11.5px] text-[var(--color-text-muted)]">
                Read-only sample address in this frontend preview.
              </p>
            </div>
          </div>

          {/* Local Save / Reset Actions */}
          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--color-divider)] pt-5">
            {hasUnsavedChanges && (
              <MavlyButton
                type="button"
                variant="subtle"
                size="sm"
                onClick={handleResetDraft}
              >
                Reset
              </MavlyButton>
            )}
            <MavlyButton
              type="submit"
              variant="primary"
              size="sm"
              disabled={!hasUnsavedChanges || savingProfile}
            >
              {savingProfile ? 'Saving...' : 'Save Changes'}
            </MavlyButton>
          </div>
        </form>
      </motion.section>

      <AvatarPickerModal
        isOpen={avatarModalOpen}
        currentAvatarId={currentPresetAvatarId}
        saving={savingPreset}
        saveError={presetSaveError}
        onClose={() => {
          if (!savingPreset) setAvatarModalOpen(false);
        }}
        onSaveAvatar={handleSavePresetAvatar}
      />

      {pendingUpload && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="upload-avatar-title"
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
          onClick={handleCancelUpload}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[440px] rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-6 shadow-[var(--color-shadow-popover)]"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3
                  id="upload-avatar-title"
                  className="text-[17px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]"
                >
                  Adjust Profile Photo
                </h3>
                <p className="mt-0.5 truncate text-[12.5px] text-[var(--color-text-muted)]">
                  {pendingUpload.fileName}
                </p>
              </div>
              <button
                type="button"
                aria-label="Cancel photo upload"
                disabled={uploadingPhoto}
                onClick={handleCancelUpload}
                className="cursor-pointer rounded-lg p-1.5 text-[var(--color-text-muted)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] disabled:opacity-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-5 flex flex-col items-center gap-4">
              <div className="relative h-44 w-44 overflow-hidden rounded-full border-2 border-[var(--color-accent)] bg-[var(--color-background)]">
                <img
                  src={pendingUpload.objectUrl}
                  alt="Profile photo preview"
                  className="h-full w-full object-cover transition-transform duration-150"
                  style={{ transform: `scale(${pendingUpload.zoom})` }}
                />
              </div>

              <div className="w-full">
                <div className="flex items-center justify-between text-[12px] text-[var(--color-text-muted)]">
                  <span>Crop zoom</span>
                  <span className="tabular-nums">{pendingUpload.zoom.toFixed(1)}x</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={2.5}
                  step={0.1}
                  value={pendingUpload.zoom}
                  disabled={uploadingPhoto}
                  onChange={(e) =>
                    setPendingUpload((prev) =>
                      prev ? { ...prev, zoom: Number(e.target.value) } : null
                    )
                  }
                  aria-label="Crop zoom"
                  className="mt-1.5 w-full accent-[var(--color-accent)]"
                />
              </div>

              {uploadingPhoto && (
                <div className="w-full space-y-1">
                  <div className="flex justify-between text-[11.5px] text-[var(--color-text-muted)]">
                    <span>Uploading...</span>
                    <span className="tabular-nums">{uploadProgress}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--color-accent-tint)]">
                    <div
                      className="h-full rounded-full bg-[var(--color-accent)] transition-[width] duration-150"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="mt-6 flex justify-end gap-2.5">
              <MavlyButton
                type="button"
                variant="secondary"
                size="sm"
                disabled={uploadingPhoto}
                onClick={handleCancelUpload}
              >
                Cancel
              </MavlyButton>
              <MavlyButton
                type="button"
                variant="primary"
                size="sm"
                disabled={uploadingPhoto}
                onClick={() => void handleSaveUpload()}
              >
                {uploadingPhoto && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{uploadingPhoto ? 'Uploading...' : 'Save Photo'}</span>
              </MavlyButton>
            </div>
          </div>
        </div>
      )}

      {/* Account Preferences Card (Only supported local UI preferences) */}
      <motion.section
        aria-labelledby="account-preferences-heading"
        initial={shouldReduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.28, delay: 0.05, ease: easeMinimal }}
        className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 sm:p-7"
      >
        <div className="border-b border-[var(--color-divider)] pb-4">
          <h2
            id="account-preferences-heading"
            className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]"
          >
            Account Preferences
          </h2>
          <p className="mt-0.5 text-[13px] text-[var(--color-text-muted)]">
            Supported interface preferences stored locally for this preview.
          </p>
        </div>

        <div className="divide-y divide-[var(--color-divider)]">
          <div className="flex items-center justify-between gap-4 py-4">
            <div>
              <p className="text-[14px] font-medium text-[var(--color-text-primary)]">
                Composer keyboard hints
              </p>
              <p className="mt-0.5 text-[13px] text-[var(--color-text-muted)]">
                Show ⌘ Enter submission shortcut cues inside the prompt composer.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={showShortcutHints}
              onClick={() => setShowShortcutHints((prev) => !prev)}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                showShortcutHints
                  ? 'border-[var(--color-accent)] bg-[var(--color-accent)]'
                  : 'border-[var(--color-border-strong)] bg-[var(--color-surface-subtle)]'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full transition-transform duration-150 ${
                  showShortcutHints
                    ? 'translate-x-5 bg-[var(--color-accent-contrast)]'
                    : 'translate-x-1 bg-[var(--color-text-muted)]'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-4 pt-4">
            <div>
              <p className="text-[14px] font-medium text-[var(--color-text-primary)]">
                Prefer compact navigation on launch
              </p>
              <p className="mt-0.5 text-[13px] text-[var(--color-text-muted)]">
                Preview preference for starting with a collapsed dashboard sidebar.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={compactSidebarDefault}
              onClick={() => setCompactSidebarDefault((prev) => !prev)}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                compactSidebarDefault
                  ? 'border-[var(--color-accent)] bg-[var(--color-accent)]'
                  : 'border-[var(--color-border-strong)] bg-[var(--color-surface-subtle)]'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full transition-transform duration-150 ${
                  compactSidebarDefault
                    ? 'translate-x-5 bg-[var(--color-accent-contrast)]'
                    : 'translate-x-1 bg-[var(--color-text-muted)]'
                }`}
              />
            </button>
          </div>
        </div>
      </motion.section>
    </div>
  );
};
