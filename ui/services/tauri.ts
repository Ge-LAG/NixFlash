import { desktopCommand, type DesktopCommand } from './desktop';
import { invoke } from '@tauri-apps/api/core';
import type { BuildStatus, DiagnosticReport, ImageManifest, Profile, ProjectSnapshot } from '../contracts';
import type { CacheRequest, CopyReport, ExportLocation, InstallReport, Inventory, NixFlashService, OfflineBundle, WritePlan } from './types';

function diagnostic(value: unknown): DiagnosticReport {
  let candidate = value;
  if (typeof candidate === 'string') {
    try { candidate = JSON.parse(candidate); } catch { candidate = null; }
  }
  if (candidate && typeof candidate === 'object' && 'code' in candidate) {
    const report = candidate as Partial<DiagnosticReport>;
    return {
      phase: report.phase ?? 'export',
      code: report.code ?? 'copy_failed',
      action: report.action ?? 'resume_with_new_operation',
      architecture: report.architecture ?? null,
      target_attribute: report.target_attribute ?? null,
    };
  }
  return { phase: 'export', code: 'copy_failed', action: 'resume_with_new_operation', architecture: null, target_attribute: null };
}

export class TauriService implements NixFlashService {
  readonly mode = 'tauri' as const;
  constructor(readonly desktop?: DesktopCommand) {}

  pickPath(kind: 'folder' | 'file', title: string) {
    return (this.desktop ?? desktopCommand)('picker', { kind, title });
  }

  async openFolder(path: string) {
    await (this.desktop ?? desktopCommand)('open', { path });
  }

  private lastError: DiagnosticReport = { phase: 'inspection', code: 'invalid_project', action: 'select_valid_project', architecture: null, target_attribute: null };

  private async call<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
    try {
      return await invoke<T>(command, args);
    } catch (cause) {
      this.lastError = diagnostic(cause);
      throw new Error(this.lastError.code);
    }
  }

  inspectProject(path: string): Promise<ProjectSnapshot> {
    return this.call('inspect_project', { path });
  }

  listProfiles(path: string, consent: boolean, revision: string, lockSha256: string): Promise<Profile[]> {
    return this.call('list_profiles', { path, revision, lockSha256, accepted: consent });
  }

  buildAndExport(path: string, profileId: string, consent: boolean, revision: string, lockSha256: string, eco = false, notify = false, incremental = false): Promise<ImageManifest> {
    return this.call('build_and_export', { path, profileId, revision, lockSha256, accepted: consent, eco, notify, incremental });
  }

  cacheAction(request: CacheRequest): Promise<string> {
    // Keep local cache paths and failures out of shareable build reports.
    return invoke<string>('cache_action', { request });
  }

  buildStatus(): Promise<BuildStatus | null> {
    // Monitoring is optional. Its errors must never replace a build diagnostic.
    return invoke<BuildStatus | null>('build_status');
  }

  cancelBuild(): Promise<void> {
    return this.call('cancel_build');
  }

  openImager(manifest: ImageManifest): Promise<void> {
    return this.call('open_imager', { manifestSha256: manifest.sha256 });
  }

  exportLocation(manifest: ImageManifest): Promise<ExportLocation> {
    return this.call('export_location', { manifestSha256: manifest.sha256 });
  }

  listDevices(): Promise<Inventory> {
    return this.call('list_devices');
  }

  createWritePlan(deviceId: string, manifest: ImageManifest): Promise<WritePlan> {
    return this.call('create_write_plan', { deviceId, manifestSha256: manifest.sha256 });
  }

  confirmPlan(plan: WritePlan, phrase: string): Promise<WritePlan> {
    return this.call('confirm_plan', { planId: plan.plan_id, phrase });
  }

  flashVirtual(plan: WritePlan, phrase: string): Promise<CopyReport> {
    return this.call('flash_virtual', { planId: plan.plan_id, phrase });
  }

  createOfflineBundle(manifest: ImageManifest): Promise<OfflineBundle> {
    return this.call('create_offline_bundle', { manifestSha256: manifest.sha256 });
  }

  installVirtual(bundle: OfflineBundle, targetId: string, bootId: string, flashPhrase: string, installPhrase: string, plan: WritePlan): Promise<InstallReport> {
    return this.call('install_virtual', {
      manifestSha256: bundle.manifest.sha256,
      targetId,
      bootId,
      planId: plan.plan_id,
      flashPhrase,
      installPhrase,
      machineId: 'virtual-machine',
    });
  }

  diagnostic(): DiagnosticReport {
    return this.lastError;
  }
}
