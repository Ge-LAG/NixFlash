import { invoke } from '@tauri-apps/api/core';
import type { BuildStatus, ImageManifest, ProjectSnapshot } from '../contracts';
import type { ExportLocation } from './types';

export type ProjectRef = { path: string; revision: string; lock_sha256: string; accepted: boolean };
export type BuildRequest = ProjectRef & {
  profile: string; output: string; incremental: boolean; archive: boolean; eco: boolean; notify: boolean;
};

export interface Forecast {
  derivations_to_build: number | null;
  paths_to_fetch: number | null;
  local_outputs_of_two: number | null;
  download_bytes: number | null;
}

export type Verified = { manifest: ImageManifest; location: ExportLocation };
export type Update = { target: string; branch: string; changes: string };
export type Check = { id: string; level: 'ok' | 'optional' | 'blocked' | 'unknown'; value: string | null };
export interface Job {
  id: string;
  state: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
  path: string;
  profile: string;
  revision: string;
  lock_sha256: string;
  started: number;
  status: BuildStatus | null;
  location: ExportLocation | null;
  manifest: ImageManifest | null;
  error: string | null;
  events: { elapsed: number; phase: string }[];
  archive: string | null;
  incremental: boolean;
}

type BoundImage = { file: string; expected: ImageManifest };
export type LifecycleRequest = {
  area: 'vault' | 'images' | 'storage' | 'activity' | 'usb';
  action: string;
  [key: string]: unknown;
};

type Commands = {
  lifecycle: [LifecycleRequest, Record<string, unknown>];
  locale: [Record<string, never>, string | null];
  source: [{ path: string }, { path: string; branch: string | null; origin?: string | null; project: ProjectSnapshot }];
  github_import: [{ url: string; branch: string; parent: string }, string];
  picker: [{ kind: 'folder' | 'file'; title: string }, string | null];
  git_preview: [ProjectRef & { origin?: string | null }, Update];
  git_apply: [ProjectRef & Pick<Update, 'target' | 'branch'>, null];
  start: [BuildRequest, Job];
  plan: [BuildRequest, Forecast];
  history: [Record<string, never>, Job[]];
  cancel: [{ id: string }, null];
  verify: [{ file: string; expected?: ImageManifest }, Verified];
  imager: [BoundImage & { trusted_sha256?: string }, null];
  report: [BoundImage, string];
  open: [{ path: string }, null];
  diagnostics: [{ path?: string }, Check[]];
  quit: [Record<string, never>, null];
};

export type DesktopCommand = <K extends keyof Commands>(
  action: K, args: Commands[K][0]
) => Promise<Commands[K][1]>;

export const desktopCommand: DesktopCommand = <K extends keyof Commands>(action: K, args: Commands[K][0]) =>
  invoke<Commands[K][1]>('desktop_action', { action, args });
