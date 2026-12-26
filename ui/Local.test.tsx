import { fireEvent, render, screen } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import App from './App';
import type { ImageManifest, Profile, ProjectSnapshot } from './contracts';
import { TauriService } from './services/tauri';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const path = '/test/projet avec espaces';
const profile: Profile = {
  id: 'pi5', name: 'Pi test', description: 'Profil du clone', architecture: 'aarch64',
  kind: 'sd_card', encoding: 'zstd', target_attribute: 'nixosConfigurations.pi5.config.system.build.sdImage',
};
const snapshot: ProjectSnapshot = {
  name: 'test', revision: '1'.repeat(40), lock_sha256: 'b'.repeat(64),
  has_flake: true, has_lock: true, dirty: false, profiles: [profile],
};
const manifest: ImageManifest = {
  format_version: 1, profile_id: profile.id, profile_name: profile.name,
  profile_kind: profile.kind, architecture: profile.architecture, encoding: profile.encoding,
  target_attribute: profile.target_attribute, source_revision: snapshot.revision,
  lock_sha256: snapshot.lock_sha256, builder: 'nix', nix_version: 'nix test',
  size_bytes: 4096, sha256: 'a'.repeat(64),
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });

function inspect(changes: Partial<ProjectSnapshot> = {}) {
  ipc.mockResolvedValueOnce({ ...snapshot, ...changes });
  render(<App service={new TauriService()} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: path } });
  fireEvent.click(button('Inspecter le projet'));
}

async function selectProfile() {
  inspect();
  fireEvent.click(await screen.findByRole('checkbox'));
  ipc.mockResolvedValueOnce([profile]);
  fireEvent.click(button('Profils compatibles'));
  fireEvent.click(await screen.findByRole('button', { name: /Continuer/ }));
  fireEvent.click(button(/Profil du clone/));
  fireEvent.click(button(/Continuer/));
}

describe('Local Nix project', () => {
  beforeEach(() => { ipc.mockReset(); });

  it('disallows a dirty project before consent or evaluation', async () => {
    inspect({ dirty: true });
    expect(await screen.findByRole('alert')).toHaveTextContent('git status');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(ipc.mock.calls).toEqual([['inspect_project', { path }]]);
  });

  it('revokes consent and profiles when the path changes', async () => {
    inspect();
    fireEvent.click(await screen.findByRole('checkbox'));
    ipc.mockResolvedValueOnce([profile]);
    fireEvent.click(button('Profils compatibles'));
    await screen.findByRole('button', { name: /Continuer/ });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '/test/other' } });
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Continuer/ })).not.toBeInTheDocument();
  });

  it('exports a real profile before requesting Imager by digest, without a device argument', async () => {
    await selectProfile();
    ipc.mockResolvedValueOnce(manifest).mockResolvedValueOnce({ image_path: '/test/pi.img', manifest_path: '/test/pi.json' });
    fireEvent.click(button('Construire et exporter'));
    await screen.findByText('/test/pi.img');
    expect(ipc).toHaveBeenNthCalledWith(3, 'build_and_export', {
      path, profileId: 'pi5', revision: snapshot.revision, lockSha256: snapshot.lock_sha256, accepted: true,
    });
    expect(ipc).toHaveBeenCalledTimes(4);
    expect(screen.queryByRole('button', { name: /Continuer/ })).not.toBeInTheDocument();
    ipc.mockResolvedValueOnce(undefined);
    fireEvent.click(button('Ouvrir Raspberry Pi Imager'));
    expect(await screen.findByRole('status')).toHaveTextContent('Aucune écriture');
    expect(ipc).toHaveBeenLastCalledWith('open_imager', { manifestSha256: manifest.sha256 });

    ipc.mockRejectedValueOnce({ phase: 'verify', code: 'verification_failed', action: 'restart_from_original_image' });
    fireEvent.click(button('Ouvrir Raspberry Pi Imager'));
    expect(await screen.findByRole('alert')).toHaveTextContent('verification_failed');
    expect(screen.queryByText('/test/pi.img')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('refuses a synthetic result for a real project', async () => {
    await selectProfile();
    ipc.mockResolvedValueOnce({ ...manifest, builder: 'synthetic' });
    fireEvent.click(button('Construire et exporter'));
    expect(await screen.findByRole('alert')).toHaveTextContent('verification_failed');
    expect(ipc).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('button', { name: /Imager/ })).not.toBeInTheDocument();
  });

  it('allows cancellation and prevents navigation during the build', async () => {
    await selectProfile();
    let cancel!: () => void;
    const operation = new Promise((_, reject) => {
      cancel = () => reject({ phase: 'build', code: 'cancelled', action: 'resume_with_new_operation' });
    });
    ipc.mockReturnValueOnce(operation).mockImplementationOnce(async () => { cancel(); });
    fireEvent.click(button('Construire et exporter'));
    expect(button(/Retour/)).toBeDisabled();
    fireEvent.click(button('Annuler la construction'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Construction annulée');
    expect(ipc).toHaveBeenLastCalledWith('cancel_build', {});
    expect(button('Construire et exporter')).toBeEnabled();
  });
});
