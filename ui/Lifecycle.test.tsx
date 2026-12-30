import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ImageCatalog } from './Images';
import { Backups } from './Vault';
import { quantity } from './Lifecycle';
import { TauriService } from './services/tauri';
import type { DesktopCommand, LifecycleRequest } from './services/desktop';

const id = 'a'.repeat(64);
const repository = '/fixture/archive privée';
const snapshot = {
  id, profile: 'pi5', revision: '1'.repeat(40), lock_sha256: '2'.repeat(64),
  project: '3'.repeat(64), created: 123, bytes: 42, paths: 2, shared_bytes: 40,
  exclusive_bytes: 2, added_bytes: null, source_bytes: null,
};
const vault = {
  repository_id: 'b'.repeat(64), format: 1, key_path: '/fixture/key', snapshots: [snapshot],
  stats: { logical_bytes: 42, unique_bytes: 42, physical_bytes: 50, unique_paths: 2,
    shared_bytes: 40, saved_bytes: 0, transfer_bytes: null },
};
const rule = { mode: 'all', count: 1 };
const policy = { raw: rule, compressed: rule, cache: rule, archive: rule, snapshot: rule, alert_bytes: 0 };
const image = {
  id, profile: 'pi5', label: 'Stable', revision: snapshot.revision, lock_sha256: snapshot.lock_sha256,
  date: 123, size_bytes: 16384, sha256: 'd'.repeat(64), verified: 123, verification: 'valid',
  image: '/fixture/card.img', manifest: '/fixture/card.json', present: true,
  compressed: null, compressed_present: false, compressed_bytes: 0, backups: [],
  favorite: false, fallback: false, hardware: false, source: false, snapshot: null, archives: [],
  protection: { export: false, central: false, external: null, unknown: false }, recovery: [],
};
const catalog = {
  images: [image], policy, global_policy: policy, discovered: [], recommendations: [],
  metrics: { raw_bytes: 16384, compressed_bytes: 0, archive_bytes: 0, shared_bytes: 0,
    exclusive_bytes: 0, missing: 0, orphan_archives: 0, duplicates: 0, incomplete: 0,
    temporary: 0, free_bytes: 2 ** 32, alert: false },
};
function fixture(signature = false) {
  const calls: LifecycleRequest[] = [];
  const execute = async (_command: string, request: LifecycleRequest) => {
    calls.push(request);
    if (request.area === 'vault') {
      if (request.action === 'restore' && signature) throw 'vault_signature';
      if (request.action === 'verify') return { ...vault, verified: id };
      return vault;
    }
    if (request.action === 'projects') return { projects: [] };
    if (request.action === 'preview') return { plan: {
      id, operation: request.operation, token: 'bound', confirm: 'REMOVE 123',
      bytes: 16384, paths: [image.image],
    } };
    return catalog;
  };
  const props = {
    command: execute as unknown as DesktopCommand, language: 'en' as const, busy: false,
    run: async (operation: () => Promise<void>) => operation(),
  };
  return { calls, props };
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const open = (label: string) => fireEvent.click(screen.getByText(label));

describe('Life cycle controls', () => {
  it('distinguishes unknown and zero and preserves exact localized byte counts', () => {
    expect(quantity(null, 'en')).toBe('Unavailable');
    expect(quantity(0, 'fr')).toBe('0 o');
    expect(quantity(16384, 'en')).toBe('16 KiB (16,384 bytes)');
  });

  it('separates signed NAR savings from historical file growth and unknown network usage', async () => {
    const { props } = fixture();
    const command = vi.fn().mockResolvedValueOnce({
      ...vault,
      stats: { ...vault.stats, unique_object_bytes: 16384, unique_compressed_bytes: 12288, compression_delta_bytes: 4096 },
      projects: { [snapshot.project]: {
        ...vault.stats, unique_object_bytes: 42, unique_compressed_bytes: 138, compression_delta_bytes: -96,
      } },
      snapshots: [{ ...snapshot, next_growth_bytes: 2048 }],
    }).mockResolvedValueOnce({
      ...vault, stats: { ...vault.stats, compression_delta_bytes: null },
      snapshots: [{ ...snapshot, next_growth_bytes: null }],
    });
    render(<Backups {...props} command={command as unknown as DesktopCommand} source={null} service={new TauriService()} />);
    change('Backup repository folder', repository);
    click('Open repository');
    const growth = await screen.findByText('Estimated growth for the next snapshot');
    expect(growth.parentElement).toHaveTextContent('2 KiB (2,048 bytes)');
    expect(screen.getByText(/Median of at least three recent increments/)).toHaveTextContent('Network transfer remains unknown');
    open('Deduplication and volumes');
    expect(screen.getByText('+4 KiB (4,096 bytes)')).toBeVisible();
    fireEvent.click(screen.getByText(/Project · 333333333333/));
    expect(screen.getByText('−96 B')).toBeVisible();
    click('Open repository');
    await waitFor(() => expect(growth.parentElement).toHaveTextContent('Unavailable'));
    expect(screen.getByText('Compression savings').parentElement).toHaveTextContent('Unavailable');
  });

  it('requires an exact operation-specific preview before removing a raw file', async () => {
    const { props, calls } = fixture();
    render(<ImageCatalog {...props} open={vi.fn()} />);
    click('Load catalogs');
    await screen.findByText('Protections and manual cleanup');
    open('Protections and manual cleanup');
    click('Preview · Remove raw image');
    await screen.findByText('REMOVE 123');
    change('Enter the exact text to confirm', 'REMOVE 12');
    expect(screen.getByRole('button', { name: 'Confirm · Remove raw image' })).toBeDisabled();
    expect(calls.map(call => call.action)).toEqual(['projects', 'list', 'preview']);
    change('Enter the exact text to confirm', 'REMOVE 123');
    click('Confirm · Remove raw image');
    await waitFor(() => expect(calls).toContainEqual({ area: 'images', action: 'apply', project: '',
      operation: 'remove_raw', id, token: 'bound', confirm: 'REMOVE 123' }));
  });

  it('keeps retention changes separate from preview and apply', async () => {
    const { props, calls } = fixture();
    render(<ImageCatalog {...props} open={vi.fn()} />);
    click('Load catalogs');
    await screen.findByText('Retention rules');
    open('Retention rules');
    change('Raw images', 'latest');
    change('Versions', '5');
    click('Save rules');
    await waitFor(() => expect(calls.map(call => call.action)).toEqual(['projects', 'list', 'policy']));
    expect(calls[2]).toMatchObject({ scope: 'global', policy: { raw: { mode: 'latest', count: 5 } } });
  });

  it('restores a verified snapshot without a project and invalidates confirmation on repository change', async () => {
    const { props, calls } = fixture();
    render(<Backups {...props} source={null} service={new TauriService()} />);
    change('Backup repository folder', repository);
    click('Open repository');
    fireEvent.click(await screen.findByRole('button', { name: 'Verify snapshot' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Restore components' }));
    change('Enter the exact text to confirm', id.slice(0, 12));
    change('Backup repository folder', '/fixture/other');
    expect(screen.queryByText(/Confirm · Restore components/)).toBeNull();
    expect(calls.map(call => call.action)).toEqual(['list', 'verify']);
    click('Open repository');
    fireEvent.click(await screen.findByRole('button', { name: 'Verify snapshot' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Restore components' }));
    change('Enter the exact text to confirm', id.slice(0, 12));
    click('Confirm · Restore components');
    await waitFor(() => expect(calls).toContainEqual({ area: 'vault', action: 'restore',
      repository: '/fixture/other', snapshot: id, confirm: id }));
  });

  it('offers one-time signed import only after refusal and requires a separate confirmation', async () => {
    const { props, calls } = fixture(true);
    const source = { path: '/fixture/clone', accepted: true, revision: snapshot.revision, lock_sha256: snapshot.lock_sha256 };
    render(<Backups {...props} source={source} service={new TauriService()} />);
    change('Backup repository folder', repository);
    click('Open repository');
    fireEvent.click(await screen.findByRole('button', { name: 'Verify snapshot' }));
    fireEvent.click(await screen.findByLabelText('Attach protection to the approved clone after checking its revision'));
    click('Restore components');
    expect(screen.queryByText('Prepare one-time authorization')).toBeNull();
    change('Enter the exact text to confirm', id.slice(0, 12));
    click('Confirm · Restore components');
    fireEvent.click(await screen.findByRole('button', { name: 'Prepare one-time authorization' }));
    expect(calls.map(call => call.action)).toEqual(['list', 'verify', 'restore']);
    expect(calls[2]).toMatchObject({ project: source.path, confirm: id, snapshot: id });
    expect(screen.getByRole('button', { name: 'Confirm · Authorize signed import' })).toBeDisabled();
    change('Enter the exact text to confirm', id.slice(0, 12));
    click('Confirm · Authorize signed import');
    await waitFor(() => expect(calls).toContainEqual({ area: 'vault', action: 'restore_admin',
      repository, project: source.path, snapshot: id, confirm: id }));
  });

  it('uses the cache path for inspection and the approved project for save and import', async () => {
    const { props, calls } = fixture();
    const source = { path: '/fixture/clone', accepted: true, revision: snapshot.revision, lock_sha256: snapshot.lock_sha256 };
    const project = { project: source.path, revision: source.revision, lock_sha256: source.lock_sha256 };
    const file = '/fixture/archive.nfc';
    const service = new TauriService();
    const cache = vi.spyOn(service, 'cacheAction')
      .mockResolvedValueOnce(JSON.stringify({ entries: [{ ...snapshot, present: true, protected: true }] }))
      .mockResolvedValueOnce(JSON.stringify({ verified: snapshot, fingerprint: id }));
    render(<Backups {...props} source={source} service={service} />);
    change('Backup repository folder', repository);
    click('Open repository');
    fireEvent.click(await screen.findByText('Add components to the repository'));
    click('List protected systems');
    fireEvent.change(await screen.findByLabelText('Protected system'), { target: { value: id } });
    click('Save snapshot');
    await waitFor(() => expect(calls).toContainEqual({ area: 'vault', action: 'save', repository,
      ...project, id, include_sources: false }));
    change('Standalone .nfc archive', file);
    click('Verify before import');
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm · Import this archive' }));
    await waitFor(() => expect(calls).toContainEqual({ area: 'vault', action: 'import', repository,
      ...project, file, confirm: id }));
    expect(cache).toHaveBeenNthCalledWith(1, expect.objectContaining({ ...source, action: 'list' }));
    expect(cache).toHaveBeenNthCalledWith(2, expect.objectContaining({ ...source, action: 'verify', file }));
  });

  it('does not enable local purge authority by default', async () => {
    const { props, calls } = fixture();
    render(<Backups {...props} source={null} service={new TauriService()} />);
    change('Backup repository folder', repository);
    open('Create a new repository');
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    click('Prepare creation');
    expect(calls).toHaveLength(0);
    click('Confirm · Initialize repository');
    await waitFor(() => expect(calls).toContainEqual({ area: 'vault', action: 'init', repository, local_authority: false }));
  });
});
