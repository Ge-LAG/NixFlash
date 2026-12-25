import type { DiagnosticReport, ImageManifest, Profile, ProjectSnapshot } from '../contracts';
import type { CopyReport, Device, ExportLocation, InstallReport, Inventory, NixFlashService, OfflineBundle, WritePlan } from './types';

const profiles: Profile[] = [
  { id: 'pi5-hdmi', name: 'Raspberry Pi 5 — HDMI', description: 'ARM64 · carte prête à démarrer', architecture: 'aarch64', kind: 'sd_card', encoding: 'raw', target_attribute: 'packages.aarch64-linux.sd-hdmi' },
  { id: 'pi5-tft', name: 'Raspberry Pi 5 — TFT', description: 'ARM64 · écran 3,5 pouces et tactile', architecture: 'aarch64', kind: 'sd_card', encoding: 'zstd', target_attribute: 'packages.aarch64-linux.sd-tft' },
  { id: 'pc-uefi-installer', name: 'PC UEFI x86_64', description: 'Clé d’installation hors ligne', architecture: 'x86_64', kind: 'installer', encoding: 'zstd', target_attribute: 'packages.x86_64-linux.installer' },
];

const digest = 'a'.repeat(64);
const wait = () => new Promise(resolve => setTimeout(resolve, 40));

function device(id: string, inode: number, overrides: Partial<Device> = {}): Device {
  return {
    identity: { id, model: 'NixFlash Virtual USB', serial: 'virtual-' + id, size_bytes: 16_777_216, device_node: 1, inode, generation: 1 },
    kind: 'virtual_file', removable: true, internal: false, mounted: false, read_only: false,
    active: false, ambiguous: false, raid: false, encrypted: false, system: false, source: false,
    ...overrides,
  };
}

export class DemoService implements NixFlashService {
  readonly mode = 'demo' as const;
  private revision = '0123456789abcdef0123456789abcdef01234567';
  private lock = 'b'.repeat(64);
  private generation = 1;
  private lastError: DiagnosticReport = { phase: 'inspection', code: 'invalid_project', action: 'select_valid_project', architecture: null, target_attribute: null };

  async inspectProject(path: string): Promise<ProjectSnapshot> {
    await wait();
    if (!path.trim()) throw new Error('invalid_project');
    return { name: path.split(/[\/]/).filter(Boolean).pop() ?? 'nixflash-demo', revision: this.revision, lock_sha256: this.lock, dirty: false, has_flake: true, has_lock: true, profiles };
  }

  async listProfiles(path: string, consent: boolean): Promise<Profile[]> {
    if (!consent) throw new Error('consent_required');
    return (await this.inspectProject(path)).profiles;
  }

  async buildAndExport(_path: string, profileId: string, consent: boolean): Promise<ImageManifest> {
    await wait();
    if (!consent) throw new Error('consent_required');
    const profile = profiles.find(item => item.id === profileId);
    if (!profile) throw new Error('invalid_project');
    return {
      format_version: 1, profile_id: profile.id, profile_name: profile.name, profile_kind: profile.kind,
      architecture: profile.architecture, encoding: profile.encoding, target_attribute: profile.target_attribute,
      source_revision: this.revision, lock_sha256: this.lock, builder: 'synthetic', nix_version: null,
      size_bytes: 1_048_576, sha256: digest,
    };
  }

  async exportLocation(manifest: ImageManifest): Promise<ExportLocation> {
    return { image_path: '/demo/' + manifest.profile_id + '.img', manifest_path: '/demo/' + manifest.profile_id + '.json' };
  }

  async listDevices(): Promise<Inventory> {
    await wait();
    const devices = [
      device('virtual-a', 101),
      device('virtual-b', 102),
      device('system-disk', 103, { kind: 'unknown', removable: false, internal: true, system: true, mounted: true }),
    ];
    return {
      generation: this.generation,
      devices,
      eligibility: devices.map(item => ({ device_id: item.identity.id, eligible: !item.internal && !item.system && !item.mounted, reasons: item.internal ? ['internal' as const] : item.mounted ? ['mounted' as const] : [] })),
    };
  }

  async createWritePlan(deviceId: string, manifest: ImageManifest): Promise<WritePlan> {
    const inventory = await this.listDevices();
    const selected = inventory.devices.find(item => item.identity.id === deviceId);
    const eligibility = inventory.eligibility.find(item => item.device_id === deviceId);
    if (!selected || !eligibility?.eligible) throw new Error('protected_device');
    return { plan_id: 'plan-' + deviceId + '-' + this.generation, image_sha256: manifest.sha256, image_size_bytes: manifest.size_bytes, device: selected.identity, inventory_generation: this.generation, confirmation_token: null };
  }

  async confirmPlan(plan: WritePlan, phrase: string): Promise<WritePlan> {
    if (phrase !== 'EFFACER ' + plan.plan_id) throw new Error('confirmation_expired');
    return { ...plan, confirmation_token: 'token-' + plan.plan_id };
  }

  async flashVirtual(plan: WritePlan, phrase: string): Promise<CopyReport> {
    await wait();
    const confirmed = await this.confirmPlan(plan, phrase);
    if (!confirmed.confirmation_token || plan.inventory_generation !== this.generation) throw new Error('confirmation_expired');
    return { plan_id: plan.plan_id, bytes_written: plan.image_size_bytes, bytes_verified: plan.image_size_bytes, sha256: plan.image_sha256, synchronized: true, read_back: true };
  }

  async createOfflineBundle(manifest: ImageManifest): Promise<OfflineBundle> {
    return { manifest, components: ['uefi-boot', 'nixos-system', 'installer'], complete: manifest.profile_kind === 'installer' };
  }

  async installVirtual(bundle: OfflineBundle, targetId: string, bootId: string, flashPhrase: string, installPhrase: string, plan: WritePlan): Promise<InstallReport> {
    await wait();
    if (!bundle.complete) throw new Error('bundle_incomplete');
    if (targetId === bootId || targetId === 'system-disk' || targetId === 'witness-disk') throw new Error('protected_device');
    const confirmed = await this.confirmPlan(plan, flashPhrase);
    if (!confirmed.confirmation_token || plan.inventory_generation !== this.generation) throw new Error('confirmation_expired');
    if (installPhrase !== 'INSTALLER ' + targetId + ' ' + plan.plan_id) throw new Error('confirmation_expired');
    return { target_device_id: targetId, image_sha256: bundle.manifest.sha256, bytes_written: bundle.manifest.size_bytes, read_back: true, reboot_observed: false, simulation: true };
  }

  simulateSwap(): void {
    this.generation += 1;
  }

  diagnostic(): DiagnosticReport {
    return this.lastError;
  }
}

export const demoService = new DemoService();
