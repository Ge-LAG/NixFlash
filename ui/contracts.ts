export type Architecture = 'x86_64' | 'aarch64';
export type ProfileKind = 'sd_card' | 'installer';
export type ImageEncoding = 'raw' | 'zstd';
export type BuilderKind = 'nix' | 'synthetic';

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
