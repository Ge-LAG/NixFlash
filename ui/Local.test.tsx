import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import App from './App';
import type { BuildStatus, ImageManifest, Profile, ProjectSnapshot } from './contracts';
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
const status: BuildStatus = {
  phase: 'building', elapsed_secs: 3723,
  host: { cpu_percent: 67.5, temperature_c: 70, memory_used_bytes: 4 * 2 ** 30, memory_total_bytes: 16 * 2 ** 30, power_w: 44, power_source: 'amdgpu' },
  activity: { component: 'linux-6.12', building: 1, downloading: 3, built: 4, expected: 9 },
  profile: 'power-saver', eco_requested: true, eco_active: true,
};

function inspect(changes: Partial<ProjectSnapshot> = {}, service = new TauriService()) {
  ipc.mockResolvedValueOnce({ ...snapshot, ...changes });
  render(<App service={service} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: path } });
  fireEvent.click(button('Inspecter le projet'));
}

async function selectProfile(monitor = true, selected = profile) {
  const service = new TauriService();
  // On slow runners a dashboard poll may consume a queued IPC response.
  // Keep the command sequence independent of polling outside monitor tests.
  if (!monitor) service.buildStatus = async () => null;
  inspect({ profiles: [selected] }, service);
  fireEvent.click(await screen.findByRole('checkbox'));
  ipc.mockResolvedValueOnce([selected]);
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

  it('uses only the selected repository, even when IDs overlap with the demo or a prior clone', async () => {
    const first = { ...profile, id: 'pi5-hdmi', name: 'Field recorder', description: 'First repository',
      target_attribute: 'packages.aarch64-linux.my-recorder' };
    const second = { ...first, name: 'Radio receiver', description: 'Second repository',
      target_attribute: 'packages.aarch64-linux.radio' };
    inspect({ profiles: [first] });
    fireEvent.click(await screen.findByRole('checkbox'));
    ipc.mockResolvedValueOnce([first]);
    fireEvent.click(button('Profils compatibles'));
    fireEvent.click(await screen.findByRole('button', { name: /Continuer/ }));
    expect(button(/Field recorder/)).toHaveTextContent(first.description);
    expect(screen.queryByText(/Raspberry Pi 5/)).toBeNull();
    fireEvent.click(button(/Field recorder/));
    fireEvent.click(button(/Retour/));

    const path2 = '/test/autre';
    const revision = 'e'.repeat(40);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: path2 } });
    ipc.mockResolvedValueOnce({ ...snapshot, revision, profiles: [second] });
    fireEvent.click(button('Inspecter le projet'));
    const approval = await screen.findByRole('checkbox');
    expect(approval).not.toBeChecked();
    fireEvent.click(approval);
    ipc.mockResolvedValueOnce([second]);
    fireEvent.click(button('Profils compatibles'));
    fireEvent.click(await screen.findByRole('button', { name: /Continuer/ }));
    expect(ipc).toHaveBeenLastCalledWith('list_profiles', {
      path: path2, revision, lockSha256: snapshot.lock_sha256, accepted: true,
    });
    expect(screen.queryByText(first.name)).toBeNull();
    expect(button(/Radio receiver/)).toHaveTextContent(second.target_attribute);
    expect(button(/Radio receiver/)).toHaveAttribute('aria-pressed', 'false');
    expect(button(/Continuer/)).toBeDisabled();
    fireEvent.click(button('English'));
    expect(button(/Radio receiver/)).toHaveTextContent(second.description);
  });

  it('rejects a target substituted after inspection despite a matching profile ID', async () => {
    inspect();
    fireEvent.click(await screen.findByRole('checkbox'));
    ipc.mockResolvedValueOnce([{ ...profile, target_attribute: 'packages.aarch64-linux.changed' }]);
    fireEvent.click(button('Profils compatibles'));
    expect(await screen.findByRole('alert')).toHaveTextContent('consent_required');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /Continuer/ })).toBeNull();
  });

  it('does not populate a project with examples when the repository declares no profiles', async () => {
    inspect({ profiles: [] });
    expect(await screen.findByRole('alert')).toHaveTextContent('nixflash.toml');
    expect(screen.queryByRole('button', { name: 'Profils compatibles' })).toBeNull();
    expect(screen.queryByText(/Raspberry Pi 5/)).toBeNull();
    expect(ipc).toHaveBeenCalledTimes(1);
  });

  it('exports a real profile before requesting Imager by digest, without a device argument', async () => {
    await selectProfile(false);
    ipc.mockResolvedValueOnce(manifest).mockResolvedValueOnce({ image_path: '/test/pi.img', manifest_path: '/test/pi.json' });
    fireEvent.click(button('Construire et exporter'));
    await screen.findByText('/test/pi.img');
    expect(ipc).toHaveBeenNthCalledWith(3, 'build_and_export', {
      path, profileId: 'pi5', revision: snapshot.revision, lockSha256: snapshot.lock_sha256, accepted: true,
      eco: false, notify: false, incremental: false,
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

  it('pins the displayed Pi system only after explicit selection and reports the saved link', async () => {
    await selectProfile(false);
    const option = () => screen.getByRole('checkbox', { name: /Conserver le système/ });
    expect(option()).not.toBeChecked();
    expect(screen.getByText('nixosConfigurations.pi5.config.system.build.toplevel')).toBeVisible();
    fireEvent.click(option());
    fireEvent.click(button(/Retour/));
    fireEvent.click(button(/Continuer/));
    expect(option()).not.toBeChecked();
    fireEvent.click(option());
    const system_root = '/test/gc-pi5/system';
    ipc.mockResolvedValueOnce(manifest)
      .mockResolvedValueOnce({ image_path: '/test/pi.img', manifest_path: '/test/pi.json', system_root });
    fireEvent.click(button('Construire et exporter'));
    expect(await screen.findByText(system_root)).toBeVisible();
    expect(ipc).toHaveBeenCalledWith('build_and_export', expect.objectContaining({
      incremental: true, accepted: true, profileId: profile.id, revision: snapshot.revision,
      lockSha256: snapshot.lock_sha256, notify: false, eco: false,
    }));
    fireEvent.click(button('English'));
    expect(screen.getByText('Keep the system for future images')).toBeVisible();
    expect(screen.getByText('Local retention link')).toBeVisible();
  });

  it('keeps retention unavailable for an installer profile', async () => {
    await selectProfile(false, { ...profile, kind: 'installer', architecture: 'x86_64' });
    expect(screen.queryByRole('checkbox', { name: /Conserver le système/ })).not.toBeInTheDocument();
  });

  it('refuses a synthetic result for a real project', async () => {
    await selectProfile(false);
    ipc.mockResolvedValueOnce({ ...manifest, builder: 'synthetic' });
    fireEvent.click(button('Construire et exporter'));
    expect(await screen.findByRole('alert')).toHaveTextContent('verification_failed');
    expect(ipc).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('button', { name: /Imager/ })).not.toBeInTheDocument();
  });

  it('allows cancellation and prevents navigation during the build', async () => {
    await selectProfile(false);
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

  it('only requests energy and notification options after opt-in and reports measured activity in either language', async () => {
    await selectProfile();
    for (const option of screen.getAllByRole('checkbox')) {
      expect(option).not.toBeChecked();
      fireEvent.click(option);
    }
    ipc.mockReturnValueOnce(new Promise(() => {})).mockResolvedValue(status);
    fireEvent.click(button('Construire et exporter'));
    expect(ipc).toHaveBeenCalledWith('build_and_export', expect.objectContaining({ eco: true, notify: true }));
    await screen.findByText('linux-6.12');
    expect(ipc).toHaveBeenCalledWith('build_status');
    expect(screen.getByRole('timer')).toHaveTextContent('01:02:03');
    expect(screen.getByRole('progressbar', { name: 'Constructions terminées' })).toHaveAttribute('value', '4');
    expect(screen.getByText('67,5 %')).toBeVisible();
    expect(screen.getByText('70 °C')).toBeVisible();
    expect(screen.getByText('4 / 16 Gio')).toBeVisible();
    expect(screen.getByText('Puissance AMDGPU (GPU/APU)')).toBeVisible();
    expect(screen.getByText('44 W')).toBeVisible();
    expect(screen.getByText('Éco')).toBeVisible();
    expect(screen.getByText('Notification de fin demandée')).toBeVisible();
    fireEvent.click(button('English'));
    expect(screen.getByText('67.5 %')).toBeVisible();
    expect(screen.getByText('Power saver')).toBeVisible();
    expect(screen.getByText('4 / 16 GiB')).toBeVisible();
    expect(button('Cancel build')).toBeEnabled();
  });

  it('explains how to retry if the initial power saver hold is unavailable', async () => {
    await selectProfile(false);
    fireEvent.click(screen.getByRole('checkbox', { name: /Mode éco temporaire/ }));
    ipc.mockRejectedValueOnce({ phase: 'build', code: 'eco_unavailable', action: 'check_profile_or_disable_eco' });
    fireEvent.click(button('Construire et exporter'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/décochez.*relancez la construction/);
    expect(screen.getByRole('checkbox', { name: /Mode éco temporaire/ })).toBeChecked();
    expect(button('Construire et exporter')).toBeEnabled();
    expect(ipc).toHaveBeenCalledTimes(3);
  });

  it('lets the build finish through a monitoring error and does not expose raw IPC errors', async () => {
    await selectProfile();
    let finish!: (value: ImageManifest) => void;
    ipc.mockReturnValueOnce(new Promise<ImageManifest>(resolve => { finish = resolve; }))
      .mockRejectedValueOnce(new Error('/private/detail'))
      .mockResolvedValueOnce({ image_path: '/test/pi.img', manifest_path: '/test/pi.json' });
    fireEvent.click(button('Construire et exporter'));
    await screen.findByText(/Suivi temporairement indisponible/);
    expect(screen.queryByText(/private/)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(button('Annuler la construction')).toBeEnabled();
    await act(async () => finish(manifest));
    expect(screen.getByText('/test/pi.img')).toBeVisible();
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
  });

  it('ignores a delayed status after cancellation', async () => {
    await selectProfile();
    let cancel!: () => void;
    let respond!: (s: BuildStatus) => void;
    ipc.mockReturnValueOnce(new Promise((_, reject) => {
      cancel = () => reject({ phase: 'build', code: 'cancelled', action: 'resume_with_new_operation' });
    })).mockReturnValueOnce(new Promise<BuildStatus>(resolve => { respond = resolve; }))
      .mockImplementationOnce(async () => { cancel(); });
    fireEvent.click(button('Construire et exporter'));
    await waitFor(() => expect(ipc).toHaveBeenCalledWith('build_status'));
    fireEvent.click(button('Annuler la construction'));
    await screen.findByRole('alert');
    await act(async () => respond(status));
    expect(screen.queryByText('linux-6.12')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Construction annulée');
  });

  it('resumes polling after missing status without inventing values, a total or an eco hold', async () => {
    await selectProfile();
    fireEvent.click(screen.getByRole('checkbox', { name: /Mode éco temporaire/ }));
    ipc.mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce(null).mockResolvedValueOnce({
      ...status, profile: 'balanced', eco_active: false,
      host: { cpu_percent: 0, temperature_c: null, memory_used_bytes: null, memory_total_bytes: null, power_w: null, power_source: null },
      activity: { ...status.activity, expected: null },
    }).mockResolvedValueOnce({ ...status, phase: 'verifying' });
    vi.useFakeTimers();
    try {
      fireEvent.click(button('Construire et exporter'));
      await act(async () => { await vi.advanceTimersByTimeAsync(250); });
      expect(screen.getByText(/Suivi temporairement indisponible/)).toBeVisible();
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      expect(screen.getByText('0 %')).toBeVisible();
      expect(screen.getAllByText('Indisponible')).toHaveLength(2);
      expect(screen.getByText(/mode éco demandé n’est pas confirmé/)).toBeVisible();
      expect(screen.getByText('Équilibré')).toBeVisible();
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
      expect(screen.queryByText(/AMDGPU/)).not.toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      expect(screen.getByRole('status')).toHaveTextContent('Relecture');
      expect(screen.queryByText('linux-6.12')).not.toBeInTheDocument();
      expect(screen.queryByText(/mode éco demandé n’est pas confirmé/)).not.toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });
});
