import type { DesktopCommand } from './desktop';
import type { BuildStatus, DiagnosticReport, ImageManifest, Profile, ProjectSnapshot } from '../contracts';

export type DeviceKind = 'virtual_file' | 'usb' | 'sd' | 'unknown';
export type ProtectionReason = 'system_disk' | 'source_disk' | 'internal' | 'mounted' | 'active' | 'read_only' | 'ambiguous_identity' | 'raid_member' | 'encrypted_member' | 'too_small' | 'image_changed' | 'confirmation_expired' | 'unsupported';

export interface DeviceIdentity {
  id: string;
  model: string;
  serial: string | null;
  size_bytes: number;
  device_node: number;
  inode: number;
  generation: number;
}

export interface Device {
  identity: DeviceIdentity;
  kind: DeviceKind;
  removable: boolean;
  internal: boolean;
  mounted: boolean;
  read_only: boolean;
  active: boolean;
  ambiguous: boolean;
  raid: boolean;
  encrypted: boolean;
  system: boolean;
  source: boolean;
}

export interface Eligibility {
  device_id: string;
  eligible: boolean;
  reasons: ProtectionReason[];
}

export interface Inventory {
  generation: number;
  devices: Device[];
  eligibility: Eligibility[];
  aliases?: Record<string, string>;
}

export interface WritePlan {
  plan_id: string;
  image_sha256: string;
  image_size_bytes: number;
  device: DeviceIdentity;
  inventory_generation: number;
  confirmation_token: string | null;
}

export interface CopyReport {
  plan_id: string;
  bytes_written: number;
  bytes_verified: number;
  sha256: string;
  synchronized: boolean;
  read_back: boolean;
}

export interface OfflineBundle {
  manifest: ImageManifest;
  components: string[];
  complete: boolean;
}

export interface InstallReport {
  target_device_id: string;
  image_sha256: string;
  bytes_written: number;
  read_back: boolean;
  reboot_observed: boolean;
  simulation: boolean;
}

export interface ExportLocation {
  image_path: string;
  manifest_path: string;
  system_root?: string;
}

export interface CacheRequest {
  path: string;
  revision: string;
  lock_sha256: string;
  accepted: boolean;
  action: 'list' | 'inspect_manifest' | 'probe' | 'protect' | 'release' | 'pin' | 'archive' | 'verify' | 'restore' | 'compare' | 'check_key' | 'restore_key' | 'progress' | 'restore_admin';
  target?: string;
  profile: string;
  id: string;
  file: string;
  confirm: string;
}

export interface NixFlashService {
  readonly desktop?: DesktopCommand;
  pickPath?(kind: 'folder' | 'file', title: string): Promise<string | null>;
  openFolder?(path: string): Promise<void>;
  cacheAction?(request: CacheRequest): Promise<string>;
  readonly mode: 'demo' | 'tauri';
  inspectProject(path: string): Promise<ProjectSnapshot>;
  listProfiles(path: string, consent: boolean, revision: string, lockSha256: string): Promise<Profile[]>;
  buildAndExport(path: string, profileId: string, consent: boolean, revision: string, lockSha256: string, eco?: boolean, notify?: boolean, incremental?: boolean): Promise<ImageManifest>;
  buildStatus?(): Promise<BuildStatus | null>;
  cancelBuild?(): Promise<void>;
  openImager?(manifest: ImageManifest): Promise<void>;
  exportLocation(manifest: ImageManifest): Promise<ExportLocation>;
  listDevices(): Promise<Inventory>;
  createWritePlan(deviceId: string, manifest: ImageManifest): Promise<WritePlan>;
  confirmPlan(plan: WritePlan, phrase: string): Promise<WritePlan>;
  flashVirtual(plan: WritePlan, phrase: string): Promise<CopyReport>;
  createOfflineBundle(manifest: ImageManifest): Promise<OfflineBundle>;
  installVirtual(bundle: OfflineBundle, targetId: string, bootId: string, flashPhrase: string, installPhrase: string, plan: WritePlan): Promise<InstallReport>;
  diagnostic(): DiagnosticReport;
}
