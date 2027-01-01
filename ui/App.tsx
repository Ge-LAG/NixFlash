import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { remember, usePreferences, type Recent } from './preferences';
import { Help, HistoricalDuration, local, PreferencesPanel, Prerequisites, Recents, ForecastPanel } from './Workbench';
import { CloseGuard, Follow, ImagePanel, OperationsPanel, useOperations } from './Operations';
import type { BuildRequest, Forecast, Job, Update, Verified } from './services/desktop';
import { ImageCatalog } from './Images';
import { GitHubImport } from './GitHubImport';
import { Backups } from './Vault';
import { BackupGuide } from './Lifecycle';
import CacheManager from './CacheManager';
import BuildDashboard from './BuildDashboard';
import type { DiagnosticReport, ImageManifest, Profile, ProjectSnapshot } from './contracts';
import { DemoService, demoService } from './services/demo';
import { canProtect, isUsbInstaller, reviewedProfiles } from './profiles';
import defaultService from './services';
import type { CopyReport, ExportLocation, InstallReport, Inventory, NixFlashService, OfflineBundle, WritePlan } from './services/types';
import { stepLabels, translate, type MessageKey } from './i18n';

type View = 'home' | 'operations' | 'images' | 'backups' | 'settings' | 'help';

interface AppProps { service?: NixFlashService }

function recordedExport(jobs: Job[], image: Verified) {
  return jobs.find(job => job.state === 'succeeded' && job.manifest && job.location
    && job.location.image_path === image.location.image_path
    && job.location.manifest_path === image.location.manifest_path
    && (Object.keys(image.manifest) as (keyof ImageManifest)[])
      .every(key => job.manifest?.[key] === image.manifest[key]));
}

const diagnosticCodes = ['invalid_project', 'consent_required', 'protected_device', 'confirmation_expired', 'bundle_incomplete', 'copy_failed', 'verification_failed'];

function diagnosticFor(message: string): DiagnosticReport {
  return {
    phase: message.includes('confirmation') ? 'confirmation' : 'export',
    code: diagnosticCodes.includes(message) ? message : 'copy_failed',
    action: message.includes('confirmation') ? 'reselect_target_and_confirm' : 'resume_with_new_operation',
    architecture: null,
    target_attribute: null,
  };
}

export default function App({ service: initialService = defaultService }: AppProps) {
  const prefs = usePreferences(initialService.desktop);
  const { language, chooseLocale } = prefs;
  const l = local(language);
  const [view, setView] = useState<View>('home');
  const [branch, setBranch] = useState<string | null>(null);
  const [origin, setOrigin] = useState<string | null>(null);
  const [githubMode, setGithubMode] = useState(false);
  const [update, setUpdate] = useState<Update | null>(null);
  const [sinceLast, setSinceLast] = useState<Recent>();
  const [forecast, setForecast] = useState<Forecast>();
  const [archive, setArchive] = useState(false);
  const [destination, setDestination] = useState('');
  const [image, setImage] = useState<Verified | null>(null);
  const [saved, setSaved] = useState('');
  const [cacheBusy, setCacheBusy] = useState(false);
  const [relocating, setRelocating] = useState<string>();
  const [cached, setCached] = useState<string[]>();
  const operations = useOperations(initialService.desktop);
  const [preview, setPreview] = useState(false);
  const service: NixFlashService = preview ? demoService : initialService;
  const demo = service.mode === 'demo';
  const command = !demo ? service.desktop : undefined;
  const [step, setStep] = useState(0);
  const workspace = useRef<HTMLElement>(null);
  const sourceGeneration = useRef(0);
  const [localPath, setLocalPath] = useState('');
  const path = demo ? '/demo/nixflash' : localPath;
  const [project, setProject] = useState<ProjectSnapshot | null>(null);
  const [consent, setConsent] = useState(false);
  const [cacheOpen, setCacheOpen] = useState(false);
  const cacheButton = useRef<HTMLButtonElement>(null);
  const [building, setBuilding] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [eco, setEco] = useState(false);
  const [notify, setNotify] = useState(false);
  const [incremental, setIncremental] = useState(false);
  const buildId = useRef(0);
  const [imagerRequested, setImagerRequested] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [profile, setProfile] = useState<Profile | null>(null);
  const canKeep = !demo && !!profile && canProtect(profile);
  const canPlan = !!profile && (profile.kind === 'sd_card' || isUsbInstaller(profile));
  const [manifest, setManifest] = useState<ImageManifest | null>(null);
  const [location, setLocation] = useState<ExportLocation | null>(null);
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [deviceId, setDeviceId] = useState('');
  const [plan, setPlan] = useState<WritePlan | null>(null);
  const [phrase, setPhrase] = useState('');
  const [secondPhrase, setSecondPhrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [diagnostic, setDiagnostic] = useState<DiagnosticReport | null>(null);
  const [copyReport, setCopyReport] = useState<CopyReport | null>(null);
  const [bundle, setBundle] = useState<OfflineBundle | null>(null);
  const [installReport, setInstallReport] = useState<InstallReport | null>(null);
  const t = (key: MessageKey) => translate(language, key);
  const labels = useMemo(() => stepLabels(language).slice(0, demo ? (profile?.kind === 'sd_card' ? 4 : 5) : 3), [language, demo, profile]);
  const issue = !project ? null
    : !project.has_flake || !project.has_lock ? t('missingFlake')
    : project.dirty || !project.revision ? t('dirty')
    : project.profiles.length === 0 ? t('missingProfiles') : null;

  useEffect(() => {
    workspace.current?.focus({ preventScroll: true });
    workspace.current?.scrollIntoView?.({ block: 'start' });
  }, [step, cacheOpen, view]);

  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setDiagnostic(null);
    try {
      await operation();
    } catch (cause) {
      const raw = cause instanceof Error ? cause.message : cause;
      const message = typeof raw === 'string' && (Object.prototype.hasOwnProperty.call(recovery, raw) || diagnosticCodes.includes(raw))
        ? raw : 'copy_failed';
      const report = service.diagnostic();
      const diagnostic = !demo && !command && report.code === message ? report
        : { ...diagnosticFor(message), code: message };
      setError(diagnostic.code);
      setDiagnostic(diagnostic);
      if (view === 'home' && (message === 'consent_required' || message === 'invalid_project')) {
        setConsent(false);
        setProfiles([]);
        setProfile(null);
        setUpdate(null);
        setForecast(undefined);
        setProject(null);
        setStep(0);
      }
      if (message === 'busy') operations.refresh();
      if (message === 'verification_failed' && view === 'images') setImage(null);
    } finally {
      setBusy(false);
    }
  };

  const resetOutput = () => {
    setManifest(null);
    setLocation(null);
    setImagerRequested(false);
    setBundle(null);
    setInventory(null);
    selectDevice('');
    setError('');
    setDiagnostic(null);
  };

  const resetSource = () => {
    sourceGeneration.current++;
    setStep(0);
    setBranch(null);
    setOrigin(null);
    setGithubMode(false);
    setSinceLast(undefined);
    setUpdate(null);
    setForecast(undefined);
    setArchive(false);
    setDestination('');
    setImage(null);
    setSaved('');
    setCached(undefined);
    setProject(null);
    setConsent(false);
    setCacheOpen(false);
    setEco(false);
    setNotify(false);
    setProfiles([]);
    setProfile(null);
    setIncremental(false);
    resetOutput();
  };

  const inspectSource = async (input: string, previous?: string) => {
    resetSource();
    const generation = sourceGeneration.current;
    setView('home');
    if (!demo) setLocalPath(input);
    if (!command) {
      const inspected = await service.inspectProject(input);
      if (generation === sourceGeneration.current) setProject(inspected);
      return;
    }
    const result = await command('source', { path: input });
    if (generation !== sourceGeneration.current) return;
    setLocalPath(result.path);
    setBranch(result.branch);
    setOrigin(result.origin ?? null);
    setProject(result.project);
    const last = prefs.recents.find(item => item.path === result.path || item.path === previous);
    if (last && (last.revision !== result.project.revision || last.lock_sha256 !== result.project.lock_sha256)) {
      setSinceLast(last);
    }
    prefs.updateRecents(remember(prefs.recents, result.path, result.project, previous));
    setRelocating(undefined);
  };

  const inspect = () => run(() => inspectSource(path, relocating));
  const reopen = (input: string) => run(async () => {
    setRelocating(undefined);
    await inspectSource(input);
  });
  const chooseFolder = (moved?: Recent) => run(async () => {
    const candidate = await service.pickPath?.('folder', l('Choisir un dossier', 'Choose folder'));
    if (!candidate) return;
    resetSource();
    setLocalPath(candidate);
    setRelocating(moved?.path);
  });

  const ref = project && consent && !issue ? {
    path, revision: project.revision, lock_sha256: project.lock_sha256, accepted: consent,
  } : null;
  const request: BuildRequest | null = ref && profile ? {
    ...ref, profile: profile.id, eco, notify, incremental: canKeep && incremental,
    archive: canKeep && incremental && archive, output: destination,
  } : null;
  const previewUpdate = () => run(async () => {
    if (!ref || !command) return;
    setUpdate(null);
    setUpdate(await command('git_preview', { ...ref, origin }));
  });
  const applyUpdate = () => run(async () => {
    if (!ref || !update || !command) return;
    const { branch, target } = update;
    resetSource();
    await command('git_apply', { ...ref, branch, target });
    await inspectSource(path);
  });
  const previewBuild = () => run(async () => {
    if (!request || !command) return;
    setForecast(undefined);
    setForecast(await command('plan', request));
  });
  const chooseDestination = () => run(async () => {
    const selected = await service.pickPath?.('folder', l('Destination des images', 'Image destination'));
    if (selected) setDestination(selected);
  });

  const follow = (job: Job) => {
    operations.follow(job);
    setView('operations');
  };
  const duplicate = operations.jobs.find(job => request && job.state === 'running'
    && job.path === request.path && job.profile === request.profile);
  const showImage = async (file: string, expected?: ImageManifest) => {
    if (!command) return;
    setImage(null);
    setImagerRequested(false);
    setSaved('');
    setView('images');
    const result = await command('verify', { file, expected });
    if (result.manifest.builder !== 'nix' || !/^[0-9a-f]{64}$/.test(result.manifest.sha256)
      || result.manifest.size_bytes <= 0 || (expected && expected.sha256 !== result.manifest.sha256)) {
      throw new Error('verification_failed');
    }
    const recorded = recordedExport(operations.jobs, result);
    setImage({ ...result, location: { ...result.location, system_root: recorded?.location?.system_root } });
  };
  const openExport = () => run(async () => {
    const file = await service.pickPath?.('file', l('Image ou manifeste', 'Image or manifest'));
    if (file) await showImage(file);
  });
  const imageAction = (action: 'verify' | 'imager' | 'open' | 'report', trusted_sha256?: string) => run(async () => {
    if (!command || !image) return;
    const args = { file: image.location.manifest_path, expected: image.manifest };
    if (action === 'verify') return showImage(args.file, args.expected);
    if (action === 'open') {
      await command('open', { path: args.file.slice(0, args.file.lastIndexOf('/')) || '/' });
    } else if (action === 'report') {
      setSaved('');
      setSaved(await command('report', args));
    } else {
      setImagerRequested(false);
      await command('imager', { ...args, trusted_sha256 });
      setImagerRequested(true);
    }
  });

  const loadProfiles = () => run(async () => {
    if (!project || issue || !consent) return;
    setProfiles([]);
    setProfile(null);
    setIncremental(false);
    setArchive(false);
    setForecast(undefined);
    resetOutput();
    const generation = sourceGeneration.current;
    setCached(undefined);
    const discovered = await service.listProfiles(path, consent, project.revision, project.lock_sha256);
    if (generation !== sourceGeneration.current) return;
    const items = reviewedProfiles(project.profiles, discovered);
    if (command && ref && service.cacheAction && items.some(canProtect)) {
      try {
        const raw = await service.cacheAction({ ...ref, action: 'list', profile: '', file: '', id: '', confirm: '' });
        const catalog: { entries: { profile: string; present: boolean }[] } = JSON.parse(raw);
        if (generation === sourceGeneration.current && Array.isArray(catalog.entries)) {
          setCached(catalog.entries.filter(v => v.present === true).map(v => v.profile));
        }
      } catch { /* Optional, do not report the cache as empty if it is inaccessible. */ }
    }
    if (generation === sourceGeneration.current) setProfiles(items);
  });

  const build = () => run(async () => {
    if (!profile || !project || !consent || issue) return;
    resetOutput();
    if (command) {
      if (!request) return;
      if (duplicate) { follow(duplicate); return; }
      follow(await command('start', request));
      setForecast(undefined);
      return;
    }
    buildId.current++;
    setBuilding(true);
    setCancelling(false);
    try {
      const result = await service.buildAndExport(path, profile.id, consent, project.revision, project.lock_sha256, !demo && eco, !demo && notify, canKeep && incremental);
      if (result.builder !== (demo ? 'synthetic' : 'nix') || result.profile_id !== profile.id
        || result.source_revision !== project.revision || result.lock_sha256 !== project.lock_sha256
        || result.profile_kind !== profile.kind || result.architecture !== profile.architecture
        || result.target_attribute !== profile.target_attribute || result.encoding !== profile.encoding
        || !/^[0-9a-f]{64}$/.test(result.sha256) || result.size_bytes <= 0) {
        throw new Error('verification_failed');
      }
      if (!demo) setLocation(await service.exportLocation(result));
      setManifest(result);
      setError('');
    } finally {
      buildId.current++;
      setBuilding(false);
    }
  });

  const cancel = async () => {
    if (!building || cancelling || !service.cancelBuild) return;
    const id = buildId.current;
    setError('');
    setCancelling(true);
    try { await service.cancelBuild(); }
    catch {
      if (id !== buildId.current) return;
      setCancelling(false);
      setError('cancel_failed');
    }
  };

  const openImager = () => run(async () => {
    if (!manifest || manifest.builder !== 'nix' || !service.openImager) return;
    setImagerRequested(false);
    try {
      await service.openImager(manifest);
      setImagerRequested(true);
    } catch (cause) {
      if (service.diagnostic().code !== 'unsupported') resetOutput();
      throw cause;
    }
  });

  const loadDevices = () => run(async () => {
    if (!demo) return;
    selectDevice('');
    setInventory(null);
    setInventory(await service.listDevices());
  });

  const selectDevice = (id: string) => {
    setDeviceId(id);
    setPlan(null);
    setPhrase('');
    setSecondPhrase('');
    setCopyReport(null);
    setInstallReport(null);
  };

  const preparePlan = () => run(async () => {
    if (!manifest || !deviceId) return;
    setPlan(await service.createWritePlan(deviceId, manifest));
  });

  const flash = () => run(async () => {
    if (!plan) return;
    setCopyReport(await service.flashVirtual(plan, phrase));
  });

  const swap = async () => {
    if (service instanceof DemoService) service.simulateSwap();
    setPlan(null);
    setPhrase('');
    setCopyReport(null);
    await loadDevices();
  };

  const prepareBundle = () => run(async () => {
    if (!manifest) return;
    setBundle(await service.createOfflineBundle(manifest));
    setInventory(await service.listDevices());
    setDeviceId('');
    setPlan(null);
    setPhrase('');
    setSecondPhrase('');
  });

  const install = () => run(async () => {
    if (!bundle || !deviceId || !plan) return;
    setInstallReport(await service.installVirtual(bundle, deviceId, 'boot-key', phrase, secondPhrase, plan));
  });

  const canManage = !demo && !!service.cacheAction && !!project && !issue && consent;
  const managing = cacheOpen && canManage;
  const recorded = image && recordedExport(operations.jobs, image);
  const projectImage = image?.manifest.profile_kind === 'sd_card' && recorded?.path === path
    ? image.location.manifest_path : undefined;
  const go = (page: View) => {
    if (busy || cacheBusy) return;
    setView(page);
    setCacheOpen(false);
    setError('');
    setDiagnostic(null);
  };
  const menu: [View, string][] = [
    ['home', l('Projet', 'Project')], ['operations', l('Historique', 'History')],
    ['images', 'Images'], ['backups', l('Sauvegardes', 'Backups')], ['settings', l('Paramètres', 'Settings')], ['help', l('Aide', 'Help')],
  ];

  const next = () => {
    if (busy || (step === 2 && !demo)) return;
    setError('');
    setDiagnostic(null);
    setStep(current => Math.min(4, current + 1));
    if (step === 2) void loadDevices();
  };

  return (
    <div className="app-shell">
      {initialService.desktop && <CloseGuard command={initialService.desktop} language={language} locked={busy || cacheBusy}
        follow={job => { if (preview) resetSource(); setPreview(false); setCacheOpen(false); follow(job); }} />}
      <header className="topbar">
        <a className="brand" href="#main" aria-label="NixFlash"><img width="38" height="38" src="/nixflash.svg" alt="" /><span>NixFlash</span></a>
        <div className="header-actions">
          {canManage && !managing && <button className="cache-open" disabled={busy} ref={cacheButton}
            onClick={() => setCacheOpen(true)}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
              <ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v14a8 3 0 0 0 16 0V5M4 12a8 3 0 0 0 16 0" />
            </svg>{language === 'fr' ? 'Caches du projet' : 'Project caches'}
          </button>}
          <span className="demo-badge">◈ {service.mode === 'demo' ? t('demo') : t('tauriMode')}</span><button className="language-button" onClick={() => chooseLocale(language === 'fr' ? 'en' : 'fr')}>{t('language')}</button></div>
      </header>
      {prefs.saveError && <p className="warning" role="alert">{l('Stockage local indisponible. Ce changement est temporaire.', 'Local storage unavailable. This change is temporary.')}</p>}
      <main id="main" className={'main-grid' + (command ? ' workbench' : '')}>
        <aside className="sidebar">
          {command && <nav className="project-nav" aria-label={l('Sections de NixFlash', 'NixFlash sections')}>
            {operations.active && !managing && !busy && <Follow job={operations.active} language={language} onClick={() => follow(operations.active!)} />}
            {menu.map(([page, label]) => <button key={page} disabled={busy || cacheBusy}
              aria-current={!managing && view === page ? 'page' : undefined} onClick={() => go(page)}>{label}</button>)}
          </nav>}
          <p className="eyebrow">NIXOS · {l('DÉCLARATIF', 'DECLARATIVE')}</p>
          <h1>{t('appTagline')}</h1>
          {view === 'home' && !managing && <ol className="step-list" aria-label={t('progression')}>
            {labels.map((label, index) => <li key={label} className={index === step ? 'current' : index < step ? 'done' : ''} aria-current={index === step ? 'step' : undefined}><span>{index < step ? '✓' : index + 1}</span>{label}</li>)}
          </ol>}
          <div className="trust-card"><strong>{t('trustTitle')}</strong><p>{t('trustBody')}</p></div>
        </aside>
        {managing && project && <section className="workspace" ref={workspace} tabIndex={-1}>
          <CacheManager key={JSON.stringify([path, project.revision, project.lock_sha256])}
            service={service} project={project} path={path} accepted={consent} language={language}
            selected={profile?.id} onBusy={setCacheBusy}
            manifestPath={image ? projectImage : canKeep ? location?.manifest_path : undefined} onBack={() => {
              setCacheOpen(false);
              requestAnimationFrame(() => cacheButton.current?.focus());
            }} />
        </section>}
        {!managing && <section className="workspace" tabIndex={-1} ref={workspace} aria-live={building || command ? 'off' : 'polite'}>
          {building && !demo && profile && <BuildDashboard service={service} profile={profile} language={language}
            eco={eco} notify={notify} cancelling={cancelling} onCancel={cancel} />}
          <fieldset disabled={busy}>
          {command && view === 'operations' && <OperationsPanel operations={operations} language={language}
            busy={busy} cancel={id => run(async () => { await command('cancel', { id }); operations.refresh(); })}
            show={job => run(async () => {
              if (job.location && job.manifest) await showImage(job.location.manifest_path, job.manifest);
            })} reopen={reopen} />}
          {command && view === 'images' && image && <button className="text-button" onClick={() => {
            setImage(null); setSaved(''); setImagerRequested(false);
          }}>← {l('Retour au catalogue', 'Back to catalog')}</button>}
          {command && view === 'images' && <ImagePanel language={language} image={image}
            key={image?.location.manifest_path} choose={openExport}
            usb={{ command, language, busy, run }}
            recorded={!!recorded}
            verify={() => imageAction('verify')} imager={trusted => imageAction('imager', trusted)}
            launched={imagerRequested} folder={() => imageAction('open')} report={() => imageAction('report')}
            saved={saved} cache={canManage && projectImage ? () => setCacheOpen(true) : undefined} />}
          {command && view === 'images' && <div hidden={!!image}>
            <ImageCatalog command={command} language={language} busy={busy} run={run}
              source={ref?.path} open={file => run(() => showImage(file))} />
          </div>}
          {command && view === 'backups' && <Backups command={command} language={language} busy={busy} run={run}
            service={service} source={ref} />}
          {command && view === 'settings' && <PreferencesPanel prefs={prefs} />}
          {command && view === 'help' && <><Help language={language} /><BackupGuide language={language} /></>}
          {view === 'home' && <>
          {step === 0 && <Section title={t('projectTitle')} help={demo ? t('demoHelp') : t('projectHelp')}>
            {initialService.mode === 'tauri' && <button type="button" className="secondary demo-switch"
              onClick={() => { resetSource(); setPreview(!preview); setRelocating(undefined); }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {demo ? <path d="M20 12H4m7-7-7 7 7 7" /> : <><circle cx="12" cy="12" r="9" />
                  <path fill="currentColor" stroke="none" d="M10 7.5 17 12l-7 4.5z" /></>}
              </svg>
              {demo ? t('returnLocal') : t('tryDemo')}
            </button>}
            {command && <div className="intention-switch" role="group" aria-label={l('Source du projet', 'Project source')}>
              <button className={!githubMode ? 'active' : ''} aria-pressed={!githubMode}
                onClick={() => { if (githubMode) resetSource(); }}>{l('Dossier local', 'Local folder')}</button>
              <button className={githubMode ? 'active' : ''} aria-pressed={githubMode}
                onClick={() => { if (!githubMode) { resetSource(); setRelocating(undefined); setGithubMode(true); } }}>
                {l('Depuis GitHub', 'From GitHub')}
              </button>
            </div>}
            {command && githubMode ? <GitHubImport command={command} language={language} run={run}
              inspect={input => inspectSource(input)} /> : <>
            <div className="path-picker">
              <label className="field"><span>{demo ? t('demoProject') : t('projectLabel')}</span>
                <input value={path} readOnly={demo} onChange={event => {
                  resetSource(); setRelocating(undefined); setLocalPath(event.target.value);
                }} spellCheck={false} autoComplete="off" />
              </label>
              {!demo && service.pickPath && <button className="secondary" onClick={() => chooseFolder()}>
                {l('Choisir un dossier', 'Choose folder')}
              </button>}
            </div>
            <button className="primary" onClick={inspect} disabled={busy || !path.trim()}>{t('inspect')}</button>
            {command && path && <button className="text-button" onClick={() => {
              resetSource(); setRelocating(undefined); setLocalPath('');
            }}>{l('Nouveau projet', 'New project')}</button>}
            </>}
            {sinceLast && <p role="status" className="warning">
              {l('La révision ou le verrou a changé depuis la dernière inspection.', 'Revision or lock changed since last inspection.')}
              <code>Git · {sinceLast.revision} · flake.lock · {sinceLast.lock_sha256}</code>
            </p>}
            {project && <div className={issue ? 'manifest' : 'success-panel'}><strong>{issue ? '!' : '✓'} {project.name}</strong><dl>
              {origin && <div><dt>GitHub · origin</dt><dd><code>{origin}</code></dd></div>}
              {branch && <div><dt>{l('Branche', 'Branch')}</dt><dd>{branch}</dd></div>}
              <div><dt>{t('revision')}</dt><dd><code>{project.revision.slice(0, 12)}</code></dd></div>
              <div><dt>{t('flakeLock')}</dt><dd>{project.has_flake ? '✓' : '—'} / {project.has_lock ? '✓' : '—'}</dd></div>
              <div><dt>{t('lock')}</dt><dd><code>{project.lock_sha256 ? project.lock_sha256.slice(0, 16) + '…' : '—'}</code></dd></div>
            </dl>{command && <details>
              <summary>{l('Détails de la source', 'Source details')}</summary>
              <code className="path">Git · {project.revision}</code>
              <code className="path">flake.lock · {project.lock_sha256}</code>
              <code>nixflash.toml · {project.profiles.length.toLocaleString(language)} {l('profils', 'profiles')}</code>
              {!issue && <ul aria-label={l('Profils déclarés dans le dépôt', 'Profiles declared in the repository')}>
                {project.profiles.map(item => <li key={item.id}>
                  {item.name} · <code>{item.id}</code> · {item.architecture}
                  <code className="path">{item.target_attribute}</code>
                </li>)}
              </ul>}
            </details>}{issue && <p role="alert">{issue}{issue === t('dirty') && <small> · {l('Diagnostic avancé', 'Advanced diagnostic')} · <code>git status</code></small>}</p>}</div>}
            {project && !issue && <label className="consent"><input type="checkbox" checked={consent} onChange={event => { sourceGeneration.current++; setConsent(event.target.checked); setUpdate(null); setForecast(undefined); setArchive(false); setProfiles([]); setProfile(null); setIncremental(false); resetOutput(); }} /><span>{demo ? t('demoConsent') : t('consent')}</span></label>}
            {project && !issue && <button className="secondary" onClick={loadProfiles} disabled={!consent || busy}>{t('profiles')}</button>}
            {consent && profiles.length > 0 && <button className="primary" onClick={next}>{t('continue')}</button>}
            {command && ref && <details className="nf-card">
              <summary>{l('Actualiser le projet Git', 'Update Git project')}</summary>
              <p>{l('La recherche contacte le serveur Git et récupère les révisions. Le dossier de travail ne change qu’après confirmation.',
                'Checking contacts the Git server and fetches revisions. The working tree changes only after confirmation.')}</p>
              <button className="secondary" onClick={previewUpdate}>{l('Rechercher les changements', 'Check for changes')}</button>
              {update && (update.target === ref.revision ? <p>{l('À jour', 'Up to date')}</p> : <>
                <p>{update.branch} · <code>{ref.revision} → {update.target}</code></p>
                <pre>{update.changes}</pre>
                <button className="primary" onClick={applyUpdate}>
                  {l('Confirmer la mise à jour sans fusion', 'Confirm fast-forward update')}
                </button>
              </>)}
            </details>}
            {command && <Prerequisites command={command} language={language} />}
            {command && <Recents prefs={prefs} reopen={reopen} relocate={entry => chooseFolder(entry)} />}
          </Section>}
          {step === 1 && <Section title={t('profiles')} help={demo ? t('demoHelp') : l(
            'Ces profils proviennent du fichier nixflash.toml de la révision sélectionnée.',
            'These profiles come from nixflash.toml at the selected revision.')}>
            {!demo && project && <p className="path">{project.name} · <code>{project.revision.slice(0, 12)}</code></p>}
            <div className="profile-grid">{profiles.map(item => <button key={item.id} className={'profile-card ' + (profile?.id === item.id ? 'selected' : '')} onClick={() => { resetOutput(); setIncremental(false); setArchive(false); setForecast(undefined); setProfile(item); }} aria-pressed={profile?.id === item.id}><span className="arch">{item.architecture} · {item.encoding}</span><strong>{item.name}</strong>
              <span>{service instanceof DemoService ? service.description(item, language) : item.description}</span>
              <code>{item.id}</code><code>{item.target_attribute}</code><small>{item.kind === 'sd_card' ? t('directCard') : t('installerCard')}</small>
              {command && <small>{l('Dernière construction', 'Last build')} · {
                operations.jobs.find(job => job.path === path && job.profile === item.id && job.state === 'succeeded')?.revision.slice(0, 12)
                ?? t('unknown')}</small>}
              {cached && canProtect(item) && <small>{cached.includes(item.id) ? l('Cache disponible', 'Cache available') : l('Aucun cache enregistré', 'No saved cache')}</small>}
            </button>)}</div>
            <Nav onBack={() => setStep(0)} onNext={() => setStep(2)} nextLabel={t('continue')} disabled={!profile} t={t} />
          </Section>}
          {step === 2 && building && !demo && <Nav onBack={() => setStep(1)} t={t} />}
          {step === 2 && (demo || !building) && <Section title={t('exportTitle')} help={t('exportHelp')}>
            <div className="warning"><span aria-hidden="true">!</span><div><strong>{demo ? t('syntheticOnly') : t('realBuildWarning')}</strong><p>{project?.name} · {project?.revision.slice(0, 12)}</p><p>{profile?.name} · {profile?.target_attribute}</p></div></div>
            {!demo && <div className="build-options">
              <label className="consent"><input type="checkbox" checked={eco} onChange={event => setEco(event.target.checked)} />
                <span><strong>{t('ecoOption')}</strong><small>{t('ecoHelp')}</small></span></label>
              <label className="consent"><input type="checkbox" checked={notify} onChange={event => setNotify(event.target.checked)} />
                <span><strong>{t('notifyOption')}</strong><small>{t('notifyHelp')}</small></span></label>
              {canKeep && profile && <label className="consent keep-system">
                <input type="checkbox" checked={incremental} onChange={event => { setIncremental(event.target.checked); setArchive(false); setForecast(undefined); }} />
                <span><strong>{t('incrementalOption')}</strong><small>{l('Incrémental recommandé', 'Incremental recommended')}</small><small>{t('incrementalHelp')}</small>
                  <code className="path">nixosConfigurations.{profile.id}.config.system.build.toplevel</code>
                </span>
              </label>}
            </div>}
            {command && <>
              {canKeep && incremental && <label className="consent">
                <input type="checkbox" checked={archive} onChange={event => setArchive(event.target.checked)} />
                <span>{l('Créer une archive chiffrée des composants après réussite. Sauvegardez séparément la clé privée.',
                  'Archive components in an encrypted backup after success. Back up the private key separately.')}</span>
              </label>}
              <Prerequisites command={command} language={language} path={destination || undefined} />
              <button className="secondary" onClick={chooseDestination}>{l('Dossier de destination', 'Destination folder')}</button>
              {destination ? <><code className="path">{destination}</code>
                <button className="text-button" onClick={() => setDestination('')}>{l('Rétablir le dossier par défaut', 'Reset destination')}</button>
              </> : <span className="subtle">{l('Dossier par défaut', 'Default folder')}</span>}
              <div className="nf-card">
                <p>{l('Nix peut contacter le réseau pour estimer le travail. Aucune construction, écriture sur un support ou modification de protection.',
                  'Nix may use the network to estimate the work. No build, media write or protection change.')}</p>
                <button className="secondary" onClick={previewBuild} disabled={!canPlan || busy}>
                  {l('Prévoir la construction', 'Preview build')}
                </button>
                {!canPlan && <p>{l('La cible de ce profil ne permet pas de prévision.',
                  'Preview is unavailable for this profile’s target.')}</p>}
                {forecast && <ForecastPanel forecast={forecast} language={language} installer={profile?.kind === 'installer'}
                  incremental={canKeep && incremental} />}
                {request && !operations.offline && <HistoricalDuration jobs={operations.jobs} request={request} language={language} />}
              </div>
            </>}
            {duplicate ? <Follow job={duplicate} language={language} onClick={() => follow(duplicate)} /> :
            <button className="primary" onClick={build} disabled={busy || !consent}>{building ? t('building') : t('build')}</button>}
            {manifest && <article className="manifest"><h3>{t('manifest')} · {manifest.profile_name}</h3><dl>
              <div><dt>{t('builder')}</dt><dd>{manifest.builder} {manifest.nix_version}</dd></div>
              <div><dt>{t('revision')}</dt><dd><code>{manifest.source_revision}</code></dd></div>
              <div><dt>{t('rawSize')}</dt><dd>{manifest.size_bytes.toLocaleString(language)} {t('bytes')}</dd></div>
              <div><dt>{t('imageHash')}</dt><dd><code className="hash">{manifest.sha256}</code></dd></div>
              {location && <div><dt>{t('localExport')}</dt><dd><code className="path">{location.image_path}</code><code className="path">{location.manifest_path}</code><small>{t('localOnly')}</small></dd></div>}
              {location?.system_root && <div><dt>{t('systemRoot')}</dt>
                <dd><code className="path">{location.system_root}</code><small>{t('systemRootHelp')}</small></dd></div>}
            </dl></article>}
            {location && manifest?.builder === 'nix' && manifest.profile_kind === 'sd_card' && manifest.architecture === 'aarch64' && service.openImager && <>
              <p>{t('imagerHelp')}</p>
              <button className="primary" onClick={openImager}>{busy ? t('checkingImage') : t('openImager')}</button>
              {imagerRequested && <p role="status">{t('imagerRequested')}</p>}
            </>}
            <Nav onBack={() => { resetOutput(); setIncremental(false); setArchive(false); setForecast(undefined); setStep(1); }} onNext={demo ? next : undefined} nextLabel={t('continue')} disabled={!manifest} t={t} />
          </Section>}
          {demo && step === 3 && <Section title={t('supportTitle')} help={t('supportHelp')}>
            <button className="secondary" onClick={loadDevices}>↻ {t('refresh')}</button>
            <div className="device-list">{inventory?.devices.map(device => {
              const eligibility = inventory.eligibility.find(item => item.device_id === device.identity.id);
              return <label key={device.identity.id} className={'device-row ' + (!eligibility?.eligible ? 'protected' : '')}><input type="radio" name="device" value={device.identity.id} checked={deviceId === device.identity.id} disabled={!eligibility?.eligible} onChange={() => selectDevice(device.identity.id)} /><span className="device-icon">▣</span><span><strong>{device.identity.model}</strong><small>{device.identity.id} · {device.identity.size_bytes.toLocaleString(language)} {t('bytes')} · inode {device.identity.inode}</small>{!eligibility?.eligible && <small role="alert">⛔ {t('protected')} : {eligibility?.reasons.join(', ')}</small>}</span><span className="status-text">{eligibility?.eligible ? '✓ ' + t('eligible') : '⛔ ' + t('protected')}</span></label>;
            })}</div>
            {!deviceId && <p className="hint">{t('noSelection')}</p>}
            {deviceId && !plan && <button className="primary" onClick={preparePlan}>{t('preparePlan')}</button>}
            {plan && <div className="confirmation-panel"><h3>{t('confirmation')}</h3><p>{t('confirmHelp')}</p><code>EFFACER {plan.plan_id}</code><label className="field"><span>{t('confirmation')}</span><input value={phrase} onChange={event => setPhrase(event.target.value)} autoComplete="off" /></label><button className="danger" onClick={flash} disabled={busy || !phrase}>{busy ? t('flashing') : t('flash')}</button></div>}
            <button className="text-button" onClick={swap}>⇄ {t('exchange')}</button>
            {copyReport && <div className="success-panel" role="status"><strong>✓ {t('copied')}</strong><p>{copyReport.bytes_verified} {t('bytes')} · SHA-256 {copyReport.sha256.slice(0, 16)}…</p></div>}
            <Nav onBack={() => setStep(2)} onNext={profile?.kind === 'installer' ? () => { selectDevice(''); setStep(4); void prepareBundle(); } : undefined} nextLabel={t('continue')} disabled={!copyReport} t={t} />
          </Section>}
          {demo && step === 4 && <Section title={t('installTitle')} help={t('installHelp')}>
            {!bundle && <button className="primary" onClick={prepareBundle}>{t('prepareBundle')}</button>}
            {bundle && <div className={bundle.complete ? 'success-panel' : 'warning'}><strong>{bundle.complete ? '✓ ' + t('bundleComplete') : t('bundleIncomplete')}</strong><p>{bundle.components.join(' · ')}</p></div>}
            {bundle?.complete && <>
              <p className="hint">{t('bootKey')} : <code>boot-key</code> · {t('witness')} : <code>witness-disk</code></p>
              <label className="field"><span>{t('targetLabel')}</span><select value={deviceId} onChange={event => selectDevice(event.target.value)}><option value="">—</option>{inventory?.devices.filter(device => inventory.eligibility.find(item => item.device_id === device.identity.id)?.eligible).map(device => <option key={device.identity.id} value={device.identity.id}>{device.identity.id}</option>)}</select></label>
              {deviceId && !plan && <button className="primary" onClick={preparePlan}>{t('preparePlan')}</button>}
              {plan && <div className="confirmation-panel">
                <h3>{t('confirmation')}</h3><p>{t('confirmHelp')}</p>
                <code>EFFACER {plan.plan_id}</code>
                <label className="field"><span>{t('confirmation')}</span><input value={phrase} onChange={event => setPhrase(event.target.value)} autoComplete="off" /></label>
                <code>INSTALLER {deviceId} {plan.plan_id}</code>
                <label className="field"><span>{t('secondConfirmation')}</span><input value={secondPhrase} onChange={event => setSecondPhrase(event.target.value)} autoComplete="off" /></label>
                <button className="danger" onClick={install} disabled={!deviceId || !phrase || !secondPhrase || busy}>{t('install')}</button>
              </div>}
            </>}
            {installReport && <div className="success-panel" role="status"><strong>✓ {t('installReadback')}</strong><p>{installReport.bytes_written} {t('bytes')}</p><p role="note">◌ {t('rebootUnknown')} : <code>reboot_observed={String(installReport.reboot_observed)}</code> · <code>simulation={String(installReport.simulation)}</code></p></div>}
            <Nav onBack={() => { selectDevice(''); setBundle(null); setStep(3); }} t={t} />
          </Section>}
          </>}
          </fieldset>
          {command && busy && <p className="busy-indicator" role="status">{l('Opération en cours…', 'Working…')}</p>}
          {error && <div className="error-banner" role="alert"><strong>{t('operationRefused')} · {error}</strong><span>{t(recovery[error] ?? 'recovery')}</span>{diagnostic && <pre aria-label={t('diagnostic')}>{JSON.stringify(diagnostic, null, 2)}</pre>}</div>}
        </section>}
      </main>
    </div>
  );
}

const recovery: Record<string, MessageKey> = {
  no_space: 'noSpace', truncated_input: 'invalidImage', destination_exists: 'destinationExists',
  github_exists: 'githubExists', github_access: 'githubAccess', github_project: 'githubProject',
  invalid_input: 'invalidInput', git_failed: 'gitFailed', busy: 'taskBusy', unavailable: 'unavailable',
  archive_failed: 'archiveFailed', invalid_project: 'invalidInput', consent_required: 'reinspect', builder_unavailable: 'installNix',
  build_failed: 'checkNix', ambiguous_output: 'checkOutput', cancelled: 'cancelled',
  eco_unavailable: 'ecoUnavailable',
  unsupported: 'imagerUnavailable', verification_failed: 'invalidImage', cancel_failed: 'cancelFailed',
};

function Section({ title, help, children }: { title: string; help: string; children: ReactNode }) {
  return <div className="section"><header className="section-header"><p className="eyebrow">NIXFLASH</p><h2>{title}</h2><p>{help}</p></header>{children}</div>;
}

function Nav({ onBack, onNext, nextLabel, disabled = false, t }: { onBack: () => void; onNext?: () => void; nextLabel?: string; disabled?: boolean; t: (key: MessageKey) => string }) {
  return <nav className="nav-buttons" aria-label={t('navigation')}><button className="text-button" onClick={onBack}>← {t('back')}</button>{onNext && <button className="primary" onClick={onNext} disabled={disabled}>{nextLabel} →</button>}</nav>;
}
