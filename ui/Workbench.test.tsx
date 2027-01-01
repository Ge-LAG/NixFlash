import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import App from './App';
import { Follow } from './Operations';
import { languageKey, readRecents, recentsKey, remember, resolveLanguage } from './preferences';
import { TauriService } from './services/tauri';
import { desktopCommand, type Job } from './services/desktop';
import { DemoService } from './services/demo';
import type { ImageManifest, ProjectSnapshot } from './contracts';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const root = '/fixture/Mon projet été';
const project: ProjectSnapshot = {
  name: 'Fiction', revision: 'a'.repeat(40), lock_sha256: 'b'.repeat(64), has_lock: true,
  has_flake: true, dirty: false,
  profiles: [{
    id: 'pi5', name: 'Fixture board', description: 'Fixture', encoding: 'zstd',
    architecture: 'aarch64', kind: 'sd_card', target_attribute: 'packages.aarch64-linux.sd',
  }],
};
const job: Job = {
  id: 'job-123', state: 'running', path: root, profile: 'pi5', revision: project.revision,
  lock_sha256: project.lock_sha256, started: 100, status: null, manifest: null, location: null,
  error: null, events: [{ elapsed: 0, phase: 'preparing' }], archive: null, incremental: false,
};
const image: ImageManifest = {
  format_version: 1, profile_id: 'pi5', profile_name: 'Fixture board', profile_kind: 'sd_card',
  architecture: 'aarch64', encoding: 'zstd', target_attribute: 'packages.aarch64-linux.sd',
  source_revision: project.revision, lock_sha256: project.lock_sha256, builder: 'nix',
  nix_version: 'fixture', size_bytes: 4096, sha256: 'd'.repeat(64),
};

function runtime() {
  const state = {
    locale: 'fr_CA.UTF-8', project, picked: root as string | null, jobs: [] as Job[],
    missing: false, rejectPlan: false, verified: image, origin: '', collision: false,
  };
  const calls: { action: string; args: unknown }[] = [];
  vi.mocked(invoke).mockImplementation(async (name, payload) => {
    if (name === 'list_profiles') return state.project.profiles;
    if (name === 'cache_action') return JSON.stringify({ entries: [] });
    if (name !== 'desktop_action') throw new Error(String(name));
    const { action, args } = payload as { action: string; args: unknown };
    calls.push({ action, args });
    switch (action) {
      case 'locale': return state.locale;
      case 'diagnostics': return [{ id: 'disk', level: 'ok', value: String(1024 ** 3) }];
      case 'github_import':
        if (state.collision) throw 'github_exists';
        state.origin = 'git@github.com:example/music.git';
        return '/work/music';
      case 'source':
        if (state.missing) throw 'invalid_input';
        return { path: state.origin ? '/work/music' : root, branch: 'main', origin: state.origin, project: state.project };
      case 'picker': return state.picked;
      case 'history': return state.jobs;
      case 'plan':
        if (state.rejectPlan) throw 'consent_required';
        return { local_outputs_of_two: 1, paths_to_fetch: null, derivations_to_build: 27, download_bytes: null };
      case 'start': state.jobs = [job]; return job;
      case 'cancel': state.jobs = [{ ...job, state: 'cancelled' }]; return null;
      case 'git_preview': return { target: 'e'.repeat(40), branch: 'main', changes: 'flake.lock | 2 +-' };
      case 'git_apply': state.project = { ...project, revision: 'e'.repeat(40) }; return null;
      case 'verify': return {
        manifest: state.verified,
        location: { image_path: state.verified.profile_kind === 'installer' ? '/out/card.iso' : '/out/card.img',
          manifest_path: '/out/card.json' },
      };
      case 'imager': return null;
      default: throw new Error('unexpected command');
    }
  });
  const mount = () => render(<App service={new TauriService(desktopCommand)} />);
  return { mount, state, calls };
}

const button = (name: RegExp | string) => screen.getByRole('button', { name });
const click = (name: RegExp | string) => fireEvent.click(button(name));
const path = () => screen.getByRole('textbox');
const inspect = async () => {
  fireEvent.change(path(), { target: { value: root + '/folder' } });
  click('Inspecter le projet');
  const approval = await screen.findByRole('checkbox');
  expect(path()).toHaveValue(root);
  expect(approval).not.toBeChecked();
  fireEvent.click(approval);
};
const prepare = async () => {
  await inspect();
  click('Profils compatibles');
  fireEvent.click(await screen.findByRole('button', { name: /Continuer/ }));
  click(/Fixture board/);
  click(/Continuer/);
  await screen.findByText(/1 Gio/);
};

describe('Local desktop workflow', () => {
  it('switches to sample data without inspecting a real source or carrying over approval', async () => {
    const { mount, calls } = runtime();
    mount();
    await inspect();
    const demo = button('Essayer avec des données fictives');
    expect(demo).toBeVisible();
    expect(demo).not.toHaveClass('text-button');
    fireEvent.click(demo);
    expect(path()).toHaveValue('/demo/nixflash');
    expect(screen.queryByRole('checkbox')).toBeNull();
    click('Inspecter le projet');
    expect(await screen.findByRole('checkbox')).not.toBeChecked();
    expect(calls.filter(c => c.action === 'source')).toHaveLength(1);
    expect(calls.some(c => c.action === 'start' || c.action === 'plan')).toBe(false);
    click('Revenir au clone local');
    expect(path()).toHaveValue(root);
    expect(screen.queryByRole('checkbox')).toBeNull();
    click('English');
    expect(button('Try sample data')).toBeVisible();
  });

  it('imports only on demand and inspects the resulting root without reusing approval or saving URLs', async () => {
    const { mount, calls } = runtime();
    mount();
    await inspect();
    click('Depuis GitHub');
    expect(screen.queryByRole('checkbox')).toBeNull();
    const url = 'git@github.com:example/music.git';
    fireEvent.change(screen.getByLabelText('Adresse du dépôt GitHub'), { target: { value: url } });
    fireEvent.change(screen.getByLabelText('Branche facultative'), { target: { value: 'feature/live' } });
    fireEvent.change(screen.getByLabelText('Dossier parent du clone'), { target: { value: '/work' } });
    expect(calls.some(c => c.action === 'github_import')).toBe(false);
    click('Cloner et inspecter');
    await screen.findByText(url);
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(path()).toHaveValue('/work/music');
    fireEvent.click(screen.getByText('Détails de la source'));
    const declared = screen.getByRole('list', { name: 'Profils déclarés dans le dépôt' });
    expect(declared).toHaveTextContent(project.profiles[0].target_attribute);
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(calls.find(c => c.action === 'github_import')?.args).toEqual({ url, branch: 'feature/live', parent: '/work' });
    expect(calls.filter(c => c.action === 'source').map(c => c.args)).toContainEqual({ path: '/work/music' });
    expect(calls.some(c => ['start', 'plan', 'git_preview'].includes(c.action))).toBe(false);
    expect(readRecents()[0].path).toBe('/work/music');
    expect(localStorage.getItem(recentsKey)).not.toContain('github.com');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByText('Actualiser le projet Git'));
    click('Rechercher les changements');
    await waitFor(() => expect(calls.find(c => c.action === 'git_preview')?.args).toMatchObject({ origin: url }));
  });

  it('blocks credential-bearing URLs and preserves existing folders on collision', async () => {
    const { mount, state, calls } = runtime();
    state.collision = true;
    mount();
    click('Depuis GitHub');
    const address = screen.getByLabelText('Adresse du dépôt GitHub');
    fireEvent.change(screen.getByLabelText('Dossier parent du clone'), { target: { value: '/work' } });
    fireEvent.change(address, { target: { value: 'https://token@github.com/example/music' } });
    expect(button('Cloner et inspecter')).toBeDisabled();
    fireEvent.change(address, { target: { value: 'https://github.com/example/music' } });
    click('Cloner et inspecter');
    expect(await screen.findByRole('alert')).toHaveTextContent('Le dossier existe déjà');
    expect(calls.find(c => c.action === 'github_import')?.args).toMatchObject({ branch: '' });
    expect(calls.some(c => c.action === 'source')).toBe(false);
    expect(readRecents()).toEqual([]);
  });

  it('handles regional locales, unsupported locales, manual overrides and system reset', async () => {
    expect(resolveLanguage('system', 'fr-CA')).toBe('fr');
    expect(resolveLanguage('system', 'fr_FR.UTF-8')).toBe('fr');
    expect(resolveLanguage('system', 'en-AU')).toBe('en');
    expect(resolveLanguage('system', 'pt-BR')).toBe('en');
    const { mount } = runtime();
    const first = mount();
    click('English');
    expect(localStorage.getItem(languageKey)).toBe('en');
    first.unmount();
    mount();
    click('Settings');
    fireEvent.change(screen.getByLabelText('App language'), { target: { value: 'system' } });
    expect(await screen.findByText('Apparence')).toBeVisible();
    expect(localStorage.getItem(languageKey)).toBeNull();
    fireEvent.change(screen.getByLabelText('Apparence'), { target: { value: 'dark' } });
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('does not inspect on picker selection and invalidates a prior approval only on selection', async () => {
    const { state, mount, calls } = runtime();
    mount();
    click('Choisir un dossier');
    await waitFor(() => expect(path()).toHaveValue(root));
    expect(calls.some(item => item.action === 'source')).toBe(false);
    await inspect();
    state.picked = null;
    click('Choisir un dossier');
    await waitFor(() => expect(button('Choisir un dossier')).toBeEnabled());
    expect(screen.getByRole('checkbox')).toBeChecked();
    state.picked = root + ' 2';
    click('Choisir un dossier');
    await waitFor(() => expect(path()).toHaveValue(state.picked));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(calls.filter(item => item.action === 'source')).toHaveLength(1);
    expect(calls.some(item => ['plan', 'start', 'git_preview'].includes(item.action))).toBe(false);
  });

  it('keeps canonical roots once, detects changes and forgets a missing project', async () => {
    const { state, mount } = runtime();
    const first = mount();
    await inspect();
    expect(readRecents()[0].path).toBe(root);
    expect(localStorage.getItem(recentsKey)).not.toContain('accepted');
    first.unmount();
    state.project = { ...project, lock_sha256: 'c'.repeat(64) };
    mount();
    click(/Rouvrir le dernier projet/);
    await screen.findByText(/depuis la dernière inspection/);
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(readRecents()).toHaveLength(1);
    state.missing = true;
    click(/Rouvrir le dernier projet/);
    await screen.findByRole('alert');
    expect(screen.queryByRole('checkbox')).toBeNull();
    click('Oublier');
    expect(readRecents()).toHaveLength(0);
    const original = remember(remember([], '/old', project), '/recent', project);
    expect(remember(original, '/new', project, '/old').map(entry => entry.path)).toEqual(['/new', '/recent']);
  });

  it('leaves demo projects out of the local list', async () => {
    render(<App service={new DemoService()} />);
    click('Inspecter le projet');
    await screen.findByRole('checkbox');
    expect(readRecents()).toEqual([]);
  });

  it('requires explicit fast-forward confirmation and clears approval on update', async () => {
    const { mount, calls } = runtime();
    mount();
    await inspect();
    fireEvent.click(screen.getByText('Actualiser le projet Git'));
    click('Rechercher les changements');
    await screen.findByText(/flake.lock \|/);
    expect(calls.some(item => item.action === 'git_apply')).toBe(false);
    click('Confirmer la mise à jour sans fusion');
    await screen.findByText(/depuis la dernière inspection/);
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(calls.find(item => item.action === 'git_apply')?.args).toMatchObject({
      branch: 'main', target: 'e'.repeat(40), revision: project.revision, lock_sha256: project.lock_sha256,
    });
  });

  it('checks free space on the actual export volume without confusing it with the source', async () => {
    const { mount, state, calls } = runtime();
    mount();
    await prepare();
    state.picked = '/fixture/autre volume';
    click('Dossier de destination');
    await waitFor(() => expect(calls).toContainEqual({ action: 'diagnostics', args: { path: state.picked } }));
    expect(calls).not.toContainEqual({ action: 'diagnostics', args: { path: root } });
    fireEvent.click(screen.getByText(/Prérequis ·/));
    expect(await screen.findByText(/1 Gio/)).toBeVisible();
  });

  it('shows a bilingual historical median using only comparable successful measurements', async () => {
    const { mount, state } = runtime();
    const status = {
      phase: 'verifying' as const, eco_requested: false, eco_active: false, profile: job.profile,
      activity: { component: null, building: 0, downloading: 0, built: 2, expected: 2 },
      host: { cpu_percent: null, temperature_c: null, memory_used_bytes: null, memory_total_bytes: null,
        power_w: null, power_source: null },
    };
    let sequence = 0;
    const past = (seconds: number, patch: Partial<Job> = {}): Job => ({
      ...job, id: 'past-' + ++sequence, state: 'succeeded',
      status: { ...status, elapsed_secs: seconds }, ...patch,
    });
    state.jobs = [
      past(7300), past(60), past(100),
      past(80, { status: { ...status, elapsed_secs: 80, eco_active: true } }),
      past(10, { status: { ...status, elapsed_secs: 10, eco_requested: true } }),
      past(20, { status: { ...status, elapsed_secs: 20, eco_requested: true, eco_active: true } }),
      past(1, { path: root + '/other' }), past(2, { profile: 'other' }), past(3, { incremental: true }),
      past(4, { state: 'cancelled' }), past(5, { lock_sha256: 'c'.repeat(64) }), past(6, { status: null }),
      past(7, { state: 'failed' }), past(8, { state: 'interrupted' }), past(0),
    ];
    mount();
    await prepare();
    expect(screen.getByText('Durée médiane observée', { exact: false })).toHaveTextContent('1 min 30 s');
    expect(screen.getByText(/4 constructions comparables/)).toHaveTextContent('sans garantie');
    click('English');
    expect(screen.getByText(/Median historical duration/)).toHaveTextContent('1 min 30 s');
    expect(screen.getByText(/4 comparable successful builds/)).toHaveTextContent('not guaranteed');
    fireEvent.click(screen.getByRole('checkbox', { name: /Temporary power saver/ }));
    expect(screen.queryByText(/Median historical duration/)).toBeNull();
    expect(screen.getByText(/needs three comparable/)).toBeVisible();
  });

  it.each([
    ['evaluating', 'Évaluation', 'Evaluating'],
    ['protecting', 'Protection des composants', 'Protecting components'],
    ['imaging', 'Construction de l’image', 'Building the image'],
  ])('translates the most recent %s event in the follow shortcut', (phase, fr, en) => {
    const current = { ...job, events: [...job.events, { phase, elapsed: 3 }] };
    const view = render(<Follow job={current} language="fr" onClick={vi.fn()} />);
    expect(button(/Suivre la construction/)).toHaveTextContent(fr);
    view.rerender(<Follow job={current} language="en" onClick={vi.fn()} />);
    expect(button(/Follow build/)).toHaveTextContent(en);
  });

  it('offers retention and both previews for a repository-defined ARM board', async () => {
    const { mount, state, calls } = runtime();
    state.project = { ...project, profiles: [{ ...project.profiles[0],
      id: 'field_unit', target_attribute: 'packages.aarch64-linux.recorder' }] };
    mount();
    await prepare();
    click('Prévoir la construction');
    expect(await screen.findByText('Prévision Nix pour l’image')).toBeVisible();
    expect(screen.queryByText('Sorties déjà présentes sur deux')).toBeNull();
    expect(screen.getByText('nixosConfigurations.field_unit.config.system.build.toplevel')).toBeVisible();
    fireEvent.click(screen.getByRole('checkbox', { name: /Conserver le système/ }));
    expect(screen.queryByText('Prévision Nix pour l’image')).toBeNull();
    click('Prévoir la construction');
    expect(await screen.findByText('Sorties déjà présentes sur deux')).toBeVisible();
    expect(calls.filter(item => item.action === 'plan').map(item => item.args)).toMatchObject([
      { profile: 'field_unit', incremental: false }, { profile: 'field_unit', incremental: true },
    ]);
  });

  it('previews and offers USB writing for a repository-defined installer attribute', async () => {
    const { mount, state, calls } = runtime();
    const target_attribute = 'packages.x86_64-linux.workshop.rescue-usb';
    state.project = { ...project, profiles: [{ ...project.profiles[0],
      id: 'rescue', kind: 'installer', encoding: 'raw', architecture: 'x86_64', target_attribute }] };
    mount();
    await prepare();
    expect(screen.queryByRole('checkbox', { name: /Conserver le système/ })).toBeNull();
    click('Prévoir la construction');
    expect(await screen.findByText('Prévision Nix pour l’ISO')).toBeVisible();
    expect(screen.queryByText('Sorties déjà présentes sur deux')).toBeNull();
    expect(calls.find(item => item.action === 'plan')?.args).toMatchObject({
      profile: 'rescue', incremental: false, archive: false,
    });
    state.verified = { ...image, profile_id: 'rescue', profile_kind: 'installer',
      encoding: 'raw', architecture: 'x86_64', target_attribute };
    state.picked = '/out/card.json';
    click('Images');
    click('Ouvrir un export');
    expect(await screen.findByRole('button', { name: 'Préparer une clé USB' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Comparer, protéger ou archiver' })).toBeNull();
  });

  it('previews separately, starts a shared job, follows it after reopening and targets cancellation', async () => {
    const { mount, calls } = runtime();
    const first = mount();
    await prepare();
    expect(screen.getByText(/après trois constructions comparables/)).toBeVisible();
    expect(screen.queryByText(/Durée médiane observée/)).toBeNull();
    click('Prévoir la construction');
    await screen.findByText('27');
    expect(screen.getByText('Inconnu')).toBeVisible();
    expect(calls.some(item => item.action === 'start')).toBe(false);
    click('Construire et exporter');
    await screen.findByText('Opérations');
    click('English');
    expect(button('Cancel build')).toBeEnabled();
    first.unmount();
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /Follow build/ }));
    click('Cancel build');
    expect(calls.some(item => item.action === 'cancel')).toBe(false);
    click('Confirm stop');
    await waitFor(() => expect(calls).toContainEqual({ action: 'cancel', args: { id: job.id } }));
  });

  it('offers to follow a CLI build instead of starting the same target again', async () => {
    const { mount, calls, state } = runtime();
    state.jobs = [job];
    mount();
    await prepare();
    expect(screen.queryByRole('button', { name: 'Construire et exporter' })).toBeNull();
    expect(screen.getAllByRole('button', { name: /Suivre la construction/ }).length).toBeGreaterThan(0);
    expect(calls.some(item => item.action === 'start')).toBe(false);
  });

  it('withdraws consent when the backend detects a concurrent source change', async () => {
    const { mount, state } = runtime();
    state.rejectPlan = true;
    mount();
    await prepare();
    click('Prévoir la construction');
    await screen.findByRole('alert');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(button('Inspecter le projet')).toBeEnabled();
  });

  it('requires a separate digest before handing an external export to Imager', async () => {
    const { mount, state, calls } = runtime();
    state.picked = '/out/card.json';
    mount();
    click('Images');
    click('Ouvrir un export');
    await screen.findByText(/Image vérifiée/);
    expect(button('Ouvrir Raspberry Pi Imager')).toBeDisabled();
    fireEvent.change(path(), { target: { value: image.sha256 } });
    click('Ouvrir Raspberry Pi Imager');
    await screen.findByText(/Aucune écriture ni vérification/);
    expect(calls.find(item => item.action === 'imager')?.args).toEqual({
      file: '/out/card.json', expected: image, trusted_sha256: image.sha256,
    });
  });
});
