import { StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import App from './App';
import CacheManager from './CacheManager';
import type { CacheRequest } from './services/types';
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
  profiles: [
    profile, { ...profile, id: 'wrong.name', name: 'Nested' },
    { ...profile, id: 'another-pc', name: 'Installer', kind: 'installer', architecture: 'x86_64',
      encoding: 'raw', target_attribute: 'packages.x86_64-linux.another-pc' },
  ],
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
  const more = await wait('Retrouver une compilation');
  expect(more).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('button', { name: 'Vérifier la présence' })).toBeNull();
  fireEvent.click(more);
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
      request: { ...request, action: 'archive', id: entry.id, target: expect.stringMatching(/^[a-f0-9]{64}$/) },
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
      request: { ...request, action: 'verify', file, target: expect.stringMatching(/^[a-f0-9]{64}$/) },
    });
    reply();
    click('Confirmer');
    await wait('Vérifier la présence');
    expect(ipc).toHaveBeenLastCalledWith('cache_action', {
      request: { ...request, action: 'restore', file, confirm: fingerprint, target: expect.stringMatching(/^[a-f0-9]{64}$/) },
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
    fireEvent.click(await wait('Retrouver une compilation'));
    await wait('Vérifier la présence');
    click('Manifeste d’un export');
    expect(screen.getByRole('textbox')).toHaveValue('/test/board.json');
    click(/Revenir au projet/);
    expect(screen.getByText('/test/board.img')).toBeVisible();
  });
});

describe('Project storage and recovery', () => {
  const gib = 2 ** 30;
  const entries = ['a', 'b', 'c'].map((letter, i) => ({
    ...entry, id: letter.repeat(64), revision: letter.repeat(40), lock_sha256: letter.repeat(64),
    bytes: (i + 5) * gib, shared_bytes: 4 * gib, exclusive_bytes: (i + 1) * gib,
    paths: 2, registered: 100 - i,
  }));
  const state = { ...catalog, entries, shared_bytes: 4 * gib, total_bytes: 10 * gib };
  const pathGroup = (name: string, n: number) => ({
    paths: ['/nix/store/' + name], count: 1, bytes: n * gib,
  });
  const comparison = {
    baseline: entries[2].id, target: entries[0].id, lock_changed: true,
    shared: pathGroup('common', 4), added: pathGroup('first', 1), removed: pathGroup('last', 3),
    delta_bytes: -2 * gib, reuse_fraction: .8, shared_path_fraction: .5,
  };
  function mount(data: object, language: 'en' | 'fr' = 'en') {
    const cacheAction = vi.fn(async (_request: CacheRequest) => JSON.stringify(data));
    const pickPath = vi.fn(async () => '/backup/clé privée');
    const service = Object.assign(new TauriService(), { cacheAction, pickPath });
    const panel = (locale: 'en' | 'fr') => <CacheManager project={snapshot} language={locale}
      path={path} accepted service={service} onBack={() => {}} />;
    const view = render(panel(language));
    return { cacheAction, pickPath, changeLanguage: (locale: 'en' | 'fr') => view.rerender(panel(locale)) };
  }

  it.each(['en', 'fr'] as const)('shows existing systems before the keyboard disclosure in %s', async language => {
    mount(state, language);
    const lookup = await wait(language === 'en' ? 'Find a previous build' : 'Retrouver une compilation');
    const cards = screen.getAllByRole('article');
    expect(cards).toHaveLength(3);
    expect(cards[2].compareDocumentPosition(lookup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(lookup).toHaveAttribute('aria-expanded', 'false');
    lookup.focus();
    expect(lookup).toHaveFocus();
    fireEvent.click(lookup);
    expect(lookup).toHaveAttribute('aria-expanded', 'true');
    expect(button(language === 'en' ? 'Export manifest' : 'Manifeste d’un export')).toBeVisible();
  });

  it('keeps initial registration expanded and marks an empty storage view', async () => {
    mount({ ...state, entries: [], archives: [], shared_bytes: 0, total_bytes: 0 });
    expect(await wait('Check availability')).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Find a previous build' })).toBeNull();
    click('Storage');
    expect(screen.getByText(/No registered systems/)).toBeVisible();
  });

  it('displays the shared volume once, exclusive entries and pairwise differences independently', async () => {
    const { cacheAction, changeLanguage } = mount(state);
    fireEvent.click(await wait('Storage'));
    expect(screen.getByRole('img', { name: /Logical NAR/ })).toBeVisible();
    const table = screen.getByRole('table');
    for (const n of [1, 2, 3, 4, 10]) expect(table).toHaveTextContent(n + ' GiB');
    click('Compare');
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: comparison.baseline } });
    cacheAction.mockResolvedValueOnce(JSON.stringify({ ...state, comparison }));
    click('Compare these versions');
    expect(await screen.findByText(/4 GiB · 80%/)).toBeVisible();
    expect(cacheAction).toHaveBeenLastCalledWith({
      ...request, action: 'compare', id: entries[2].id, target: entries[0].id,
    });
    expect(screen.getByText(/digest changed/)).toBeVisible();
    expect(screen.getByText('−2 GiB')).toBeVisible();
    expect(screen.getByText('/nix/store/last')).toBeInTheDocument();
    changeLanguage('fr');
    expect(screen.getAllByRole('combobox')[0]).toHaveValue(comparison.baseline);
    expect(screen.getByText(/4 Gio · 80\s*%/)).toBeVisible();
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: entries[1].id } });
    expect(screen.queryByText('/nix/store/last')).toBeNull();
    expect(cacheAction).toHaveBeenCalledTimes(2);
  });

  it('flags missing, identical and incompatible versions without requesting a comparison', async () => {
    const { cacheAction } = mount({ ...state, entries: [
      entries[0], { ...entries[1], present: false, bytes: 0, shared_bytes: 0, paths: 0 }, { ...entries[2], profile: 'other' },
    ] });
    fireEvent.click(await wait('Compare'));
    expect(button('Compare these versions')).toBeDisabled();
    expect(screen.getByText(/Restore both/)).toBeVisible();
    for (const index of [0, 2]) {
      fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: entries[index].id } });
      expect(button('Compare these versions')).toBeDisabled();
      expect(screen.getByText(/same profile/)).toBeVisible();
    }
    expect(cacheAction).toHaveBeenCalledTimes(1);
  });

  it('checks a missing key before requesting installation and invalidates proof when the source changes', async () => {
    const missing = { ...catalog, key_state: 'missing' };
    const { cacheAction } = mount(missing);
    fireEvent.click(await wait(/Archives ·/));
    click(/Local private key ·/);
    const key_proof = 'f'.repeat(64);
    cacheAction.mockResolvedValueOnce(JSON.stringify({ ...missing, key_proof }));
    fireEvent.click(await wait('Check backup key'));
    expect(await wait('Restore my key')).toBeEnabled();
    click('Choose');
    expect(screen.queryByRole('button', { name: 'Restore my key' })).toBeNull();
    expect(cacheAction).toHaveBeenCalledTimes(2);
  });

  it('offers administrator authorization only after verified, confirmed ordinary restore fails on signature', async () => {
    const { cacheAction } = mount(catalog);
    fireEvent.click(await wait(/Archives ·/));
    click('Choose');
    const fingerprint = 'f'.repeat(64);
    cacheAction.mockResolvedValueOnce(JSON.stringify({ ...catalog, verified: entry, fingerprint }));
    click('Verify archive');
    fireEvent.click(await wait('Restore system'));
    cacheAction.mockResolvedValueOnce(JSON.stringify({ error: 'sensitive backend details', code: 'signature' }));
    click('Confirm');
    fireEvent.click(await wait('Authorize this import only'));
    expect(screen.getByText(/one offline nix copy/)).toBeVisible();
    expect(screen.queryByText(/sensitive backend/)).toBeNull();
    click('Cancel');
    expect(cacheAction).toHaveBeenCalledTimes(3);
    expect(cacheAction.mock.calls.map(([r]) => r.action)).toEqual(['list', 'verify', 'restore']);
  });
});
