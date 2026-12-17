import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createDefaultDesignSystem,
  parseDesignSystemInput,
  type ProjectDesignSystem,
} from '../../shared/designSystem.ts';

interface DesignSystemRow {
  id: string;
  mavly_project_id: string;
  mavly_owner_id: string;
  design_system: unknown;
  revision: number;
  updated_at: string;
}

function isMissingTableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { code?: string; message?: string };
  if (record.code === '42P01') return true;
  const message = (record.message ?? '').toLowerCase();
  return message.includes('mavly_project_design_systems') && message.includes('does not exist');
}

function normalizeStoredDesign(
  raw: unknown,
  projectId: string,
  revision: number,
  updatedAt: string
): ProjectDesignSystem {
  const fallback = createDefaultDesignSystem(projectId);
  const parsed = parseDesignSystemInput(raw, {
    projectId,
    revision,
    fallback,
  });
  if (!parsed.ok) {
    return { ...fallback, revision, updatedAt };
  }
  return { ...parsed.value, projectId, revision, updatedAt };
}

export type DesignSystemLoadResult =
  | { ok: true; design: ProjectDesignSystem; exists: boolean; migrated: boolean }
  | { ok: false; code: string; status: number; message: string };

export type DesignSystemSaveResult =
  | { ok: true; design: ProjectDesignSystem }
  | {
      ok: false;
      code: string;
      status: number;
      message: string;
      current?: ProjectDesignSystem;
    };

export class DesignSystemRepository {
  constructor(private readonly client: SupabaseClient) {}

  async load(projectId: string, ownerId?: string): Promise<DesignSystemLoadResult> {
    let query = this.client
      .from('mavly_project_design_systems')
      .select('id, mavly_project_id, mavly_owner_id, design_system, revision, updated_at')
      .eq('mavly_project_id', projectId);
    if (ownerId) query = query.eq('mavly_owner_id', ownerId);
    const { data, error } = await query.maybeSingle();

    if (error) {
      if (isMissingTableError(error)) {
        return {
          ok: true,
          design: createDefaultDesignSystem(projectId),
          exists: false,
          migrated: false,
        };
      }
      return {
        ok: false,
        status: 503,
        code: 'DESIGN_SYSTEM_READ_FAILED',
        message: 'Unable to load the design system. Please try again.',
      };
    }
    if (!data) {
      return {
        ok: true,
        design: createDefaultDesignSystem(projectId),
        exists: false,
        migrated: true,
      };
    }
    const row = data as DesignSystemRow;
    return {
      ok: true,
      design: normalizeStoredDesign(
        row.design_system,
        projectId,
        Number(row.revision ?? 0),
        row.updated_at ?? new Date().toISOString()
      ),
      exists: true,
      migrated: true,
    };
  }

  async save(input: {
    projectId: string;
    ownerId: string;
    rawDesign: unknown;
    baseRevision?: number | null;
  }): Promise<DesignSystemSaveResult> {
    const existing = await this.load(input.projectId, input.ownerId);
    if (!existing.ok) {
      return { ok: false, status: existing.status, code: existing.code, message: existing.message };
    }

    if (
      existing.exists &&
      typeof input.baseRevision === 'number' &&
      Number.isFinite(input.baseRevision) &&
      existing.design.revision !== input.baseRevision
    ) {
      return {
        ok: false,
        status: 409,
        code: 'DESIGN_SYSTEM_REVISION_CONFLICT',
        message: 'This design changed in another tab. Reload to get the latest version.',
        current: existing.design,
      };
    }

    const nextRevision = existing.exists ? existing.design.revision + 1 : 1;
    const parsed = parseDesignSystemInput(input.rawDesign, {
      projectId: input.projectId,
      revision: nextRevision,
      fallback: existing.design,
    });
    if (!parsed.ok) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_DESIGN_SYSTEM',
        message: parsed.errors.slice(0, 3).join(' '),
      };
    }
    const value: ProjectDesignSystem = {
      ...parsed.value,
      projectId: input.projectId,
      revision: nextRevision,
      updatedAt: new Date().toISOString(),
    };

    try {
      if (existing.exists) {
        let update = this.client
          .from('mavly_project_design_systems')
          .update({
            design_system: value,
            revision: nextRevision,
            updated_at: value.updatedAt,
          })
          .eq('mavly_project_id', input.projectId)
          .eq('mavly_owner_id', input.ownerId);
        if (typeof input.baseRevision === 'number' && Number.isFinite(input.baseRevision)) {
          update = update.eq('revision', input.baseRevision);
        }
        const { data, error } = await update
          .select('id, mavly_project_id, mavly_owner_id, design_system, revision, updated_at')
          .maybeSingle();
        if (error) {
          if (isMissingTableError(error)) {
            return {
              ok: false,
              status: 503,
              code: 'DESIGN_SYSTEM_MIGRATION_REQUIRED',
              message: 'Apply migration 035_project_design_systems.sql before saving design changes.',
            };
          }
          return {
            ok: false,
            status: 503,
            code: 'DESIGN_SYSTEM_SAVE_FAILED',
            message: 'Unable to save the design system. Please retry.',
          };
        }
        if (!data) {
          const latest = await this.load(input.projectId, input.ownerId);
          return {
            ok: false,
            status: 409,
            code: 'DESIGN_SYSTEM_REVISION_CONFLICT',
            message: 'This design changed in another tab. Reload to get the latest version.',
            current: latest.ok && latest.exists ? latest.design : undefined,
          };
        }
        const row = data as DesignSystemRow;
        return {
          ok: true,
          design: normalizeStoredDesign(
            row.design_system,
            input.projectId,
            Number(row.revision),
            row.updated_at
          ),
        };
      }

      const { data, error } = await this.client
        .from('mavly_project_design_systems')
        .insert({
          mavly_project_id: input.projectId,
          mavly_owner_id: input.ownerId,
          design_system: value,
          revision: nextRevision,
          updated_at: value.updatedAt,
        })
        .select('id, mavly_project_id, mavly_owner_id, design_system, revision, updated_at')
        .single();
      if (error) {
        if (isMissingTableError(error)) {
          return {
            ok: false,
            status: 503,
            code: 'DESIGN_SYSTEM_MIGRATION_REQUIRED',
            message: 'Apply migration 035_project_design_systems.sql before saving design changes.',
          };
        }
        const dbCode = (error as { code?: string }).code;
        if (dbCode === '23505') {
          return {
            ok: false,
            status: 409,
            code: 'DESIGN_SYSTEM_REVISION_CONFLICT',
            message: 'This design changed in another tab. Reload to get the latest version.',
          };
        }
        return {
          ok: false,
          status: 503,
          code: 'DESIGN_SYSTEM_SAVE_FAILED',
          message: 'Unable to save the design system. Please retry.',
        };
      }
      const row = data as DesignSystemRow;
      return {
        ok: true,
        design: normalizeStoredDesign(
          row.design_system,
          input.projectId,
          Number(row.revision),
          row.updated_at
        ),
      };
    } catch {
      return {
        ok: false,
        status: 503,
        code: 'DESIGN_SYSTEM_SAVE_FAILED',
        message: 'Unable to save the design system. Please retry.',
      };
    }
  }
}

/** Used by publishing; reads the latest saved design or null when absent. */
export async function loadProjectDesignSystem(
  client: SupabaseClient,
  projectId: string
): Promise<ProjectDesignSystem | null> {
  try {
    const repo = new DesignSystemRepository(client);
    const result = await repo.load(projectId);
    if (!result.ok) return null;
    return result.exists ? result.design : null;
  } catch {
    return null;
  }
}
