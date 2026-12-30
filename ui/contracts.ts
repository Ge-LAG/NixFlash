export type Architecture = 'x86_64' | 'aarch64';
export type ProfileKind = 'sd_card' | 'installer';
export type ImageEncoding = 'raw' | 'zstd';
export type BuilderKind = 'nix' | 'synthetic';

export interface BuildStatus {
  phase: 'preparing' | 'building' | 'exporting' | 'verifying';
  elapsed_secs: number;
  activity: {
    component: string | null;
    building: number;
    downloading: number;
    built: number;
    expected: number | null;
  };
  host: {
    disk_free_bytes?: number | null;
    network_rx_bps?: number | null;
    network_tx_bps?: number | null;
    cpu_percent: number | null;
    temperature_c: number | null;
    memory_used_bytes: number | null;
    memory_total_bytes: number | null;
    power_w: number | null;
    power_source: string | null;
  };
  profile: string | null;
  eco_requested: boolean;
  eco_active: boolean;
}

export interface Profile {
  id: string;
  name: string;
  description: string;
  architecture: Architecture;
  kind: ProfileKind;
  encoding: ImageEncoding;
  target_attribute: string;
}

export interface ProjectSnapshot {
  name: string;
  revision: string;
  lock_sha256: string;
  dirty: boolean;
  has_flake: boolean;
  has_lock: boolean;
  profiles: Profile[];
}

export interface ImageManifest {
  format_version: number;
  profile_id: string;
  profile_name: string;
  profile_kind: ProfileKind;
  architecture: Architecture;
  encoding: ImageEncoding;
  target_attribute: string;
  source_revision: string;
  lock_sha256: string;
  builder: BuilderKind;
  nix_version: string | null;
  size_bytes: number;
  sha256: string;
}

export interface DiagnosticReport {
  phase: string;
  code: string;
  action: string;
  architecture: Architecture | null;
  target_attribute: string | null;
}
