import { StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import App from './App';
import { TauriService } from './services/tauri';
import type { ProjectSnapshot } from './contracts';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const profile = {
  id: 'pi5', name: 'Board', kind: 'sd_card', architecture: 'aarch64',
  description: 'Fixture', encoding: 'zstd', target_attribute: 'packages.aarch64-linux.sd',
} as const;
const path = '/fixture/local project';
const revision = 'a'.repeat(40);
const lock_sha256 = 'f'.repeat(64);
const snapshot: ProjectSnapshot = {
  name: 'Fixture', revision, lock_sha256, dirty: false, has_flake: true, has_lock: true,
  profiles: [profile, { ...profile, id: 'wrong.name', name: 'Nested' }],
};
const entry = {
  id: '10acbe82'.repeat(8), profile: 'pi5', revision, lock_sha256, present: true,
  bytes: 2 ** 30, paths: 10, shared_bytes: 2 ** 29, protected: true, path: '/nix/store/fixture',
};
const archive = { id: entry.id, profile: 'pi5', revision, bytes: 12345, file: '/backup/board.nfc' };
const catalog = {
  entries: [entry], archives: [archive], key_path: '/keys/demo-key', archive_dir: '/backup',
  total_bytes: 2 ** 30, free_bytes: 2 ** 34,
};
const request = { path, revision, lock_sha256, accepted: true, id: '', profile: '', file: '', confirm: '' };
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const wait = (name: string | RegExp) => screen.findByRole('button', { name });
const reply = (data = {}) => ipc.mockResolvedValueOnce(JSON.stringify({ ...catalog, ...data }));

async function consent() {
  render(<StrictMode><App service={new TauriService()} /></StrictMode>);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: path } });
  ipc.mockResolvedValueOnce(snapshot);
  click('Inspecter le projet');
  const box = await screen.findByRole('checkbox');
  expect(screen.queryByText('Caches du projet')).toBeNull();
  fireEvent.click(box);
  expect(ipc).toHaveBeenCalledTimes(1);
}

async function open() {
  await consent();
  reply();
  click('Caches du projet');
  await wait('Vérifier la présence');
  expect(ipc).toHaveBeenCalledTimes(2);
  expect(ipc).toHaveBeenLastCalledWith('cache_action', { request: { ...request, action: 'list' } });
}

describe('Local cache manager', () => {
  beforeEach(() => { ipc.mockReset(); });

  it('probes first, limits simple profiles and requests protection separately', async () => {
    await open();
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByText('16 Gio')).toBeVisible();
    expect(screen.getByText(/512 Mio en commun/)).toBeVisible();
    expect(screen.queryByText('Protéger ce système')).toBeNull();
    reply({ probe: { ...entry, present: false, bytes: 0, paths: 0 } });
    click('Vérifier la présence');
    await screen.findByText(/Système absent/);
    expect(screen.queryByText('Protéger ce système')).toBeNull();
    reply({ probe: entry });
    click('Vérifier la présence');
    fireEvent.click(await wait('Protéger ce système'));
    expect(ipc).toHaveBeenLastCalledWith('cache_action', {
      request: { ...request, action: 'probe', profile: 'pi5' },
    });
    reply();
    click('Confirmer');
    await screen.findByText('Système protégé.');
    expect(ipc).toHaveBeenLastCalledWith('cache_action', {
      request: { ...request, action: 'protect', profile: 'pi5' },
    });
    expect(ipc.mock.calls.map(call => call[0])).not.toContain('build_and_export');
  });

  it('inspects an older export before consent and binds lookup and protection to the same manifest', async () => {
    await open();
    click('Manifeste d’un export');
    const file = '/backup/board v1.json';
    const choose = (value: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value } });
    choose('relative.json');
    expect(button('Lire le manifeste')).toBeDisabled();
    choose(file);
    const origin = {
      revision: 'c'.repeat(40), profile: 'old-board', bytes: 2 ** 31,
      lock_sha256: 'b'.repeat(64), fingerprint: 'd'.repeat(64),
    };
    reply({ origin });
    click('Lire le manifeste');
    await wait('Vérifier cette version');
    expect(screen.getByText('Git · ' + origin.revision)).toBeVisible();
    expect(screen.getByText('flake.lock · ' + origin.lock_sha256)).toBeVisible();
    expect(screen.getByText(/Taille déclarée de l’image · 2 Gio/)).toBeVisible();
    expect(ipc).toHaveBeenLastCalledWith('cache_action', {
      request: { ...request, action: 'inspect_manifest', file },
    });
    click('Vérifier cette version');
    click('Annuler');
    expect(ipc).toHaveBeenCalledTimes(3);
    choose('/backup/different.json');
    expect(screen.queryByText('Vérifier cette version')).toBeNull();
    choose(file);
    reply({ origin });
    click('Lire le manifeste');
    fireEvent.click(await wait('Vérifier cette version'));
    expect(screen.getByText('SHA-256 du manifeste · ' + origin.fingerprint)).toBeVisible();
    expect(ipc).toHaveBeenCalledTimes(4);
    reply({ probe: entry });
    click(/Je fais confiance à cette révision/);
    fireEvent.click(await wait('Protéger ce système'));
    const historical = { ...request, file, profile: origin.profile, confirm: origin.fingerprint };
    expect(ipc).toHaveBeenLastCalledWith('cache_action', {
      request: { ...historical, action: 'probe' },
    });
    expect(screen.getByText('Git · ' + origin.revision)).toBeVisible();
    reply();
    click('Confirmer');
    await screen.findByText('Système protégé.');
    expect(ipc).toHaveBeenLastCalledWith('cache_action', {
      request: { ...historical, action: 'protect' },
    });
    expect(ipc.mock.calls.map(call => call[0])).not.toContain('build_and_export');
  });

  it('refuses to evaluate a manifest with an invalid profile', async () => {
    await open();
    click('Manifeste d’un export');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '/backup/board.json' } });
    reply({ origin: { ...entry, fingerprint: 'e'.repeat(64), profile: 'nested.name' } });
    click('Lire le manifeste');
    await screen.findByRole('alert');
    expect(screen.queryByText('Vérifier cette version')).toBeNull();
    expect(ipc).toHaveBeenCalledTimes(3);
  });

  it('requires an exact release code and allows protection again', async () => {
    await open();
    click('Retirer la protection');
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'wrongkey' } });
    expect(button('Confirmer')).toBeDisabled();
    fireEvent.change(input, { target: { value: '10acbe82' } });
    reply({ entries: [{ ...entry, protected: false }] });
    click('Confirmer');
    await wait('Réactiver la protection');
    expect(screen.queryByText('Créer une archive')).toBeNull();
    expect(ipc).toHaveBeenLastCalledWith('cache_action', {
      request: { ...request, action: 'release', id: entry.id, confirm: '10acbe82' },
    });
    click('Réactiver la protection');
    reply();
    click('Confirmer');
    await wait('Retirer la protection');
    expect(ipc).toHaveBeenLastCalledWith('cache_action', {
      request: { ...request, action: 'pin', id: entry.id },
    });
  });

  it('confirms encryption and binds restore to the verified file and its hash', async () => {
    await open();
    click('Créer une archive');
    expect(screen.getByText(/clé privée age/)).toBeVisible();
    reply();
    click('Confirmer');
    await wait('Vérifier l’archive');
    expect(ipc).toHaveBeenLastCalledWith('cache_action', {
      request: { ...request, action: 'archive', id: entry.id },
    });
    expect(screen.getByRole('textbox')).toHaveValue(archive.file);
    const fingerprint = '7'.repeat(64);
    reply({ verified: entry, fingerprint });
    click('Vérifier l’archive');
    await wait('Restaurer le système');
    const choose = (value: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value } });
    choose('relative.nfc');
    expect(screen.queryByText('Restaurer le système')).toBeNull();
    expect(button('Vérifier l’archive')).toBeDisabled();
    const file = '/external/copy.nfc';
    choose(file);
    reply({ verified: entry, fingerprint });
    click('Vérifier l’archive');
    fireEvent.click(await wait('Restaurer le système'));
    expect(screen.getByText(/multi-utilisateur/)).toBeVisible();
    expect(ipc).toHaveBeenLastCalledWith('cache_action', {
      request: { ...request, action: 'verify', file },
    });
    reply();
    click('Confirmer');
    await wait('Vérifier la présence');
    expect(ipc).toHaveBeenLastCalledWith('cache_action', {
      request: { ...request, action: 'restore', file, confirm: fingerprint },
    });
  });

  it('blocks navigation while working and withholds raw IPC failures', async () => {
    await consent();
    click('English');
    let reject!: () => void;
    ipc.mockReturnValueOnce(new Promise((_, fail) => { reject = () => fail('/private/raw'); }));
    click('Project caches');
    expect(button(/Return to project/)).toBeDisabled();
    expect(button(/Refresh/)).toBeDisabled();
    await act(async () => reject());
    expect(screen.getByRole('alert')).toHaveTextContent('Operation unavailable');
    expect(screen.queryByText(/private/)).toBeNull();
    reply({ total_bytes: -1 });
    click(/Refresh/);
    await screen.findByRole('alert');
    expect(screen.queryByText('Create archive')).toBeNull();
  });

  it('opens after export and preserves the verified image on return', async () => {
    await consent();
    ipc.mockResolvedValueOnce([profile]);
    click('Profils compatibles');
    fireEvent.click(await wait(/Continuer/));
    click(/Board/);
    click(/Continuer/);
    ipc.mockImplementation(async command => {
      if (command === 'build_status') return null;
      if (command === 'build_and_export') return {
        builder: 'nix', profile_id: profile.id, source_revision: revision, lock_sha256,
        profile_kind: profile.kind, architecture: profile.architecture, encoding: profile.encoding,
        target_attribute: profile.target_attribute, sha256: '6'.repeat(64), size_bytes: 1024,
      };
      if (command === 'export_location') return { image_path: '/test/board.img', manifest_path: '/test/board.json' };
      if (command === 'cache_action') return JSON.stringify(catalog);
      throw new Error('unexpected command');
    });
    click('Construire et exporter');
    await screen.findByText('/test/board.img');
    click('Caches du projet');
    await wait('Vérifier la présence');
    click('Manifeste d’un export');
    expect(screen.getByRole('textbox')).toHaveValue('/test/board.json');
    click(/Revenir au projet/);
    expect(screen.getByText('/test/board.img')).toBeVisible();
  });
});
