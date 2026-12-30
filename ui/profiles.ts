import type { ImageManifest, Profile } from './contracts';

// These are capabilities of the media formats. IDs, labels and output paths
// always come from the inspected project or a verified export.
export function canProtect(profile: Profile) {
  return profile.kind === 'sd_card' && profile.architecture === 'aarch64'
    && /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/.test(profile.id)
    && (profile.target_attribute.startsWith('packages.aarch64-linux.')
      || profile.target_attribute === `nixosConfigurations.${profile.id}.config.system.build.sdImage`);
}

export function isUsbInstaller(item: Profile | ImageManifest) {
  const kind = 'profile_kind' in item ? item.profile_kind : item.kind;
  return kind === 'installer' && item.architecture === 'x86_64' && item.encoding === 'raw'
    && item.target_attribute.length <= 256
    && /^packages\.x86_64-linux\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(item.target_attribute);
}

// Discovery may return a subset, never profiles from a different snapshot.
// A reused ID alone does not establish that the label or Nix target matches.
export function reviewedProfiles(declared: Profile[], available: Profile[]): Profile[] {
  const byId = new Map(declared.map(profile => [profile.id, profile]));
  const seen = new Set<string>();
  if (!available.length || byId.size !== declared.length) throw new Error('consent_required');
  return available.map(item => {
    const expected = byId.get(item.id);
    if (!expected || seen.has(item.id)
      || (Object.keys(expected) as (keyof Profile)[]).some(key => expected[key] !== item[key])) {
      throw new Error('consent_required');
    }
    seen.add(item.id);
    return expected;
  });
}
