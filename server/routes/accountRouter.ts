import crypto from 'node:crypto';
import { Router, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../config.ts';
import { readAccountStatus } from '../accountStatus.ts';
import {
  getSupabaseAdminClient,
  verifySupabaseRequestUser,
} from '../supabaseAdmin.ts';
import {
  detectImageFormat,
  resolvePresetAvatar,
} from '../avatars/catalog.ts';

const AVATAR_BUCKET = 'mavly-avatars';
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

function sendAccountError(
  res: Response,
  status: number,
  errorCode: string,
  errorMessage: string
): void {
  if (status === 401) {
    res.setHeader('WWW-Authenticate', 'Bearer');
  }
  res.status(status).json({
    errors: { errorCode, errorMessage },
    data: null,
  });
}

function defaultNameFromUser(email: string, metadata: Record<string, unknown>): string {
  if (typeof metadata.full_name === 'string' && metadata.full_name.trim()) {
    return metadata.full_name.trim();
  }
  if (typeof metadata.name === 'string' && metadata.name.trim()) {
    return metadata.name.trim();
  }
  return email.split('@')[0] || 'Mavly Builder';
}

function isMissingTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    (typeof error.message === 'string' &&
      error.message.toLowerCase().includes('user_profiles'))
  );
}

async function removePreviousUploadedAvatar(
  db: SupabaseClient,
  userId: string,
  oldStoragePath: string | null,
  newStoragePath: string | null
): Promise<void> {
  if (!oldStoragePath || oldStoragePath === newStoragePath) return;
  if (!oldStoragePath.startsWith(`${userId}/`)) return;
  try {
    // Only delete if no other profile row references this exact path.
    const { data: refs } = await db
      .from('user_profiles')
      .select('user_id')
      .eq('avatar_storage_path', oldStoragePath)
      .neq('user_id', userId)
      .limit(1);
    if (Array.isArray(refs) && refs.length > 0) return;
    await db.storage.from(AVATAR_BUCKET).remove([oldStoragePath]);
  } catch (err) {
    console.warn('[account] previous avatar cleanup skipped', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function readUserMetadata(
  adminClient: SupabaseClient | null,
  authClient: SupabaseClient,
  userId: string
): Promise<Record<string, unknown>> {
  try {
    if (adminClient) {
      const { data } = await adminClient.auth.admin.getUserById(userId);
      if (data?.user?.user_metadata && typeof data.user.user_metadata === 'object') {
        return data.user.user_metadata as Record<string, unknown>;
      }
    }
    const { data } = await authClient.auth.getUser();
    if (data?.user?.user_metadata && typeof data.user.user_metadata === 'object') {
      return data.user.user_metadata as Record<string, unknown>;
    }
  } catch {
    // Ignore metadata read error; DB row is primary.
  }
  return {};
}

async function syncAuthMetadata(
  adminClient: SupabaseClient | null,
  userId: string,
  existingMeta: Record<string, unknown>,
  patch: {
    fullName?: string;
    avatarType?: 'default' | 'preset' | 'upload';
    avatarId?: string | null;
    avatarUrl?: string | null;
    avatarStoragePath?: string | null;
  }
): Promise<void> {
  if (!adminClient) return;
  try {
    const nextMeta: Record<string, unknown> = { ...existingMeta };
    if (patch.fullName !== undefined) {
      nextMeta.full_name = patch.fullName;
      nextMeta.name = patch.fullName;
    }
    if (patch.avatarType !== undefined) {
      nextMeta.avatar_type = patch.avatarType;
    }
    if (patch.avatarId !== undefined) {
      nextMeta.avatar_id = patch.avatarId;
    }
    if (patch.avatarUrl !== undefined) {
      nextMeta.avatar_url = patch.avatarUrl;
    }
    if (patch.avatarStoragePath !== undefined) {
      nextMeta.avatar_storage_path = patch.avatarStoragePath;
    }
    await adminClient.auth.admin.updateUserById(userId, {
      user_metadata: nextMeta,
    });
  } catch (err) {
    console.warn('[account] auth metadata sync skipped', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Authenticated account status, profile details, and avatar management API.
 */
export function createAccountRouter(config: ServerConfig): Router {
  const router = Router();

  router.get('/status', async (req, res) => {
    try {
      const auth = await verifySupabaseRequestUser(req, config);
      if (!auth.ok) {
        sendAccountError(res, auth.status, auth.code, auth.message);
        return;
      }

      const snapshot = await readAccountStatus(auth.client, auth.user.id);
      if (!snapshot.available) {
        sendAccountError(
          res,
          503,
          'ACCOUNT_STATUS_UNAVAILABLE',
          'Your account status could not be verified. Please try again.'
        );
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        errors: null,
        data: {
          status: snapshot.status,
          reason: snapshot.reason,
          suspendedAt: snapshot.suspendedAt,
          available: snapshot.available,
        },
      });
    } catch (err) {
      console.error('[account] status lookup failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      sendAccountError(
        res,
        503,
        'ACCOUNT_STATUS_UNAVAILABLE',
        'Your account status could not be verified. Please try again.'
      );
    }
  });

  router.get('/profile', async (req, res) => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendAccountError(res, auth.status, auth.code, auth.message);
      return;
    }

    const { client: adminClient } = getSupabaseAdminClient(config);
    const db = adminClient ?? auth.client;
    const meta = await readUserMetadata(adminClient, auth.client, auth.user.id);

    const { data, error } = await db
      .from('user_profiles')
      .select('full_name, avatar_type, avatar_id, avatar_url, avatar_storage_path')
      .eq('user_id', auth.user.id)
      .maybeSingle();

    if (error && !isMissingTableError(error)) {
      console.error('[account] profile read failed', { message: error.message });
      sendAccountError(res, 503, 'PROFILE_UNAVAILABLE', 'Profile could not be loaded.');
      return;
    }

    const row = (data ?? null) as Record<string, unknown> | null;
    const rawType =
      (row && typeof row.avatar_type === 'string' ? row.avatar_type : null) ??
      (typeof meta.avatar_type === 'string' ? meta.avatar_type : null);
    const rawId =
      (row && typeof row.avatar_id === 'string' ? row.avatar_id : null) ??
      (typeof meta.avatar_id === 'string' ? meta.avatar_id : null);
    const rawUrl =
      (row && typeof row.avatar_url === 'string' ? row.avatar_url : null) ??
      (typeof meta.avatar_url === 'string' ? meta.avatar_url : null);

    let avatarType: 'default' | 'preset' | 'upload' = 'default';
    let avatarId: string | null = null;
    let avatarUrl: string | null = null;

    if (rawType === 'preset' && rawId) {
      const preset = resolvePresetAvatar(rawId);
      if (preset) {
        avatarType = 'preset';
        avatarId = preset.id;
        avatarUrl = preset.path;
      }
    } else if (rawType === 'upload' && rawUrl) {
      avatarType = 'upload';
      avatarUrl = rawUrl;
    } else if (!rawType && rawUrl) {
      avatarType = 'upload';
      avatarUrl = rawUrl;
    }

    const fullName =
      (row && typeof row.full_name === 'string' && row.full_name.trim()
        ? row.full_name.trim()
        : null) ?? defaultNameFromUser(auth.user.email, meta);

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      errors: null,
      data: {
        userId: auth.user.id,
        email: auth.user.email,
        fullName,
        avatarType,
        avatarId,
        avatarUrl,
      },
    });
  });

  router.put('/profile', async (req, res) => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendAccountError(res, auth.status, auth.code, auth.message);
      return;
    }

    const body =
      req.body && typeof req.body === 'object'
        ? (req.body as Record<string, unknown>)
        : {};

    const fullNameRaw = typeof body.fullName === 'string' ? body.fullName.trim() : undefined;
    if (fullNameRaw !== undefined && fullNameRaw.length > 120) {
      sendAccountError(res, 400, 'INVALID_FULL_NAME', 'Full name must be 120 characters or fewer.');
      return;
    }

    const avatarTypeInput =
      body.avatarType === 'preset' || body.avatarType === 'default'
        ? body.avatarType
        : undefined;

    let nextAvatarType: 'default' | 'preset' | undefined = avatarTypeInput;
    let nextAvatarId: string | null | undefined;
    let nextAvatarUrl: string | null | undefined;
    let nextStoragePath: string | null | undefined;

    if (avatarTypeInput === 'preset') {
      const preset = resolvePresetAvatar(body.avatarId);
      if (!preset) {
        sendAccountError(
          res,
          400,
          'INVALID_AVATAR_ID',
          'The selected avatar does not exist in the Mavly catalog.'
        );
        return;
      }
      nextAvatarId = preset.id;
      nextAvatarUrl = preset.path;
      nextStoragePath = null;
    } else if (avatarTypeInput === 'default') {
      nextAvatarId = null;
      nextAvatarUrl = null;
      nextStoragePath = null;
    }

    const { client: adminClient } = getSupabaseAdminClient(config);
    const db = adminClient ?? auth.client;
    const meta = await readUserMetadata(adminClient, auth.client, auth.user.id);

    const { data: existingRow } = await db
      .from('user_profiles')
      .select('full_name, avatar_type, avatar_id, avatar_url, avatar_storage_path')
      .eq('user_id', auth.user.id)
      .maybeSingle();

    const prev = (existingRow ?? null) as Record<string, unknown> | null;
    const prevStoragePath =
      (prev && typeof prev.avatar_storage_path === 'string' ? prev.avatar_storage_path : null) ??
      (typeof meta.avatar_storage_path === 'string' ? meta.avatar_storage_path : null);

    const resolvedFullName =
      fullNameRaw !== undefined
        ? fullNameRaw || defaultNameFromUser(auth.user.email, meta)
        : (prev && typeof prev.full_name === 'string' ? prev.full_name : null) ??
          defaultNameFromUser(auth.user.email, meta);

    const resolvedType =
      nextAvatarType ??
      (prev?.avatar_type === 'preset' || prev?.avatar_type === 'upload'
        ? (prev.avatar_type as 'preset' | 'upload')
        : 'default');
    const resolvedId =
      nextAvatarId !== undefined
        ? nextAvatarId
        : typeof prev?.avatar_id === 'string'
          ? prev.avatar_id
          : null;
    const resolvedUrl =
      nextAvatarUrl !== undefined
        ? nextAvatarUrl
        : typeof prev?.avatar_url === 'string'
          ? prev.avatar_url
          : null;
    const resolvedStoragePath =
      nextStoragePath !== undefined
        ? nextStoragePath
        : typeof prev?.avatar_storage_path === 'string'
          ? prev.avatar_storage_path
          : null;

    const { error: upsertError } = await db
      .from('user_profiles')
      .upsert(
        {
          user_id: auth.user.id,
          full_name: resolvedFullName,
          avatar_type: resolvedType,
          avatar_id: resolvedId,
          avatar_storage_path: resolvedStoragePath,
          avatar_url: resolvedUrl,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id' }
      );

    if (upsertError && !isMissingTableError(upsertError)) {
      console.error('[account] profile save failed', { message: upsertError.message });
      sendAccountError(res, 502, 'PROFILE_SAVE_FAILED', 'Could not save your profile. Please try again.');
      return;
    }

    await syncAuthMetadata(adminClient, auth.user.id, meta, {
      fullName: resolvedFullName,
      avatarType: resolvedType,
      avatarId: resolvedId,
      avatarUrl: resolvedUrl,
      avatarStoragePath: resolvedStoragePath,
    });

    if (nextAvatarType === 'preset' || nextAvatarType === 'default') {
      await removePreviousUploadedAvatar(db, auth.user.id, prevStoragePath, null);
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      errors: null,
      data: {
        userId: auth.user.id,
        email: auth.user.email,
        fullName: resolvedFullName,
        avatarType: resolvedType,
        avatarId: resolvedId,
        avatarUrl: resolvedUrl,
      },
    });
  });

  router.post('/avatar/upload', async (req, res) => {
    const auth = await verifySupabaseRequestUser(req, config);
    if (!auth.ok) {
      sendAccountError(res, auth.status, auth.code, auth.message);
      return;
    }

    const rawBody = req.body;
    if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
      sendAccountError(
        res,
        400,
        'INVALID_IMAGE_UPLOAD',
        'Please upload a valid JPG, PNG, or WebP image file.'
      );
      return;
    }

    if (rawBody.length > MAX_AVATAR_BYTES) {
      sendAccountError(
        res,
        413,
        'IMAGE_TOO_LARGE',
        'Profile photo must be 5 MB or smaller.'
      );
      return;
    }

    const format = detectImageFormat(rawBody);
    if (!format) {
      sendAccountError(
        res,
        400,
        'UNSUPPORTED_IMAGE_FORMAT',
        'Only JPG, PNG, and WebP images are supported.'
      );
      return;
    }

    const { client: adminClient } = getSupabaseAdminClient(config);
    const db = adminClient ?? auth.client;
    const meta = await readUserMetadata(adminClient, auth.client, auth.user.id);

    const { data: existingRow } = await db
      .from('user_profiles')
      .select('full_name, avatar_storage_path')
      .eq('user_id', auth.user.id)
      .maybeSingle();

    const prev = (existingRow ?? null) as Record<string, unknown> | null;
    const prevStoragePath =
      (prev && typeof prev.avatar_storage_path === 'string' ? prev.avatar_storage_path : null) ??
      (typeof meta.avatar_storage_path === 'string' ? meta.avatar_storage_path : null);

    const objectPath = `${auth.user.id}/${crypto.randomUUID()}.${format.ext}`;
    const { error: uploadError } = await db.storage
      .from(AVATAR_BUCKET)
      .upload(objectPath, rawBody, {
        contentType: format.mime,
        upsert: false,
        cacheControl: '3600',
      });

    if (uploadError) {
      console.error('[account] avatar storage upload failed', {
        message: uploadError.message,
      });
      sendAccountError(
        res,
        502,
        'AVATAR_UPLOAD_FAILED',
        'Your photo could not be uploaded. Please try again.'
      );
      return;
    }

    const { data: publicUrlData } = db.storage
      .from(AVATAR_BUCKET)
      .getPublicUrl(objectPath);
    const publicUrl = publicUrlData?.publicUrl;
    if (!publicUrl) {
      await db.storage.from(AVATAR_BUCKET).remove([objectPath]).catch(() => null);
      sendAccountError(
        res,
        502,
        'AVATAR_UPLOAD_FAILED',
        'Could not resolve uploaded photo URL.'
      );
      return;
    }

    const resolvedFullName =
      (prev && typeof prev.full_name === 'string' && prev.full_name.trim()
        ? prev.full_name.trim()
        : null) ?? defaultNameFromUser(auth.user.email, meta);

    const { error: upsertError } = await db
      .from('user_profiles')
      .upsert(
        {
          user_id: auth.user.id,
          full_name: resolvedFullName,
          avatar_type: 'upload',
          avatar_id: null,
          avatar_storage_path: objectPath,
          avatar_url: publicUrl,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id' }
      );

    if (upsertError && !isMissingTableError(upsertError)) {
      await db.storage.from(AVATAR_BUCKET).remove([objectPath]).catch(() => null);
      sendAccountError(
        res,
        502,
        'PROFILE_SAVE_FAILED',
        'Uploaded photo could not be saved to your profile.'
      );
      return;
    }

    await syncAuthMetadata(adminClient, auth.user.id, meta, {
      fullName: resolvedFullName,
      avatarType: 'upload',
      avatarId: null,
      avatarUrl: publicUrl,
      avatarStoragePath: objectPath,
    });

    await removePreviousUploadedAvatar(db, auth.user.id, prevStoragePath, objectPath);

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      errors: null,
      data: {
        userId: auth.user.id,
        email: auth.user.email,
        fullName: resolvedFullName,
        avatarType: 'upload',
        avatarId: null,
        avatarUrl: publicUrl,
      },
    });
  });

  return router;
}
