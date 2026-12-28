import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import CacheManager from './CacheManager';
import BuildDashboard from './BuildDashboard';
import type { DiagnosticReport, ImageManifest, Profile, ProjectSnapshot } from './contracts';
import { DemoService, demoService } from './services/demo';
import defaultService from './services';
import type { CopyReport, ExportLocation, InstallReport, Inventory, NixFlashService, OfflineBundle, WritePlan } from './services/types';
import { stepLabels, translate, type Language, type MessageKey } from './i18n';

interface AppProps { service?: NixFlashService }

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
  const [language, setLanguage] = useState<Language>('fr');
  const [preview, setPreview] = useState(false);
  const service: NixFlashService = preview ? demoService : initialService;
  const demo = service.mode === 'demo';
  const [step, setStep] = useState(0);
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
  const canKeep = !demo && profile?.kind === 'sd_card' && profile.architecture === 'aarch64'
    && !profile.id.includes('.') && (profile.id === 'pi5' || profile.id.startsWith('pi5-'))
    && (profile.target_attribute.startsWith('packages.aarch64-linux.')
      || profile.target_attribute === `nixosConfigurations.${profile.id}.config.system.build.sdImage`);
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
  const profileDescription = (item: Profile) => {
    if (!demo) return item.description;
    if (item.id === 'pi5-hdmi') return t('piHdmiDescription');
    if (item.id === 'pi5-tft') return t('piTftDescription');
    if (item.id === 'pc-uefi-installer') return t('pcDescription');
    return item.description;
  };
  const issue = !project ? null
    : !project.has_flake || !project.has_lock ? t('missingFlake')
    : project.dirty || !project.revision ? t('dirty')
    : project.profiles.length === 0 ? t('missingProfiles') : null;

  useEffect(() => { document.documentElement.lang = language; }, [language]);

  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setDiagnostic(null);
    try {
      await operation();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'copy_failed';
      const report = service.diagnostic();
      const diagnostic = !demo && report.code === message ? report : diagnosticFor(message);
      setError(diagnostic.code);
      setDiagnostic(diagnostic);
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

  const inspect = () => run(async () => {
    resetSource();
    setProject(await service.inspectProject(path));
  });

  const loadProfiles = () => run(async () => {
    if (!project || issue || !consent) return;
    setProfiles([]);
    setProfile(null);
    setIncremental(false);
    resetOutput();
    setProfiles(await service.listProfiles(path, consent, project.revision, project.lock_sha256));
  });

  const build = () => run(async () => {
    if (!profile || !project || !consent || issue) return;
    resetOutput();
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

  const next = () => {
    if (busy || (step === 2 && !demo)) return;
    setError('');
    setDiagnostic(null);
    setStep(current => Math.min(4, current + 1));
    if (step === 2) void loadDevices();
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#main" aria-label="NixFlash"><span className="brand-mark">N</span><span>NixFlash</span></a>
        <div className="header-actions">
          {canManage && !managing && <button className="cache-open" disabled={busy} ref={cacheButton}
            onClick={() => setCacheOpen(true)}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
              <ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v14a8 3 0 0 0 16 0V5M4 12a8 3 0 0 0 16 0" />
            </svg>{language === 'fr' ? 'Caches du projet' : 'Project caches'}
          </button>}
          <span className="demo-badge">◈ {service.mode === 'demo' ? t('demo') : t('tauriMode')}</span><button className="language-button" onClick={() => setLanguage(language === 'fr' ? 'en' : 'fr')}>{t('language')}</button></div>
      </header>
      <main id="main" className="main-grid">
        <aside className="sidebar">
          <p className="eyebrow">NIXOS · DECLARATIVE</p>
          <h1>{t('appTagline')}</h1>
          <ol className="step-list" aria-label={t('progression')}>
            {labels.map((label, index) => <li key={label} className={index === step ? 'current' : index < step ? 'done' : ''} aria-current={index === step ? 'step' : undefined}><span>{index < step ? '✓' : index + 1}</span>{label}</li>)}
          </ol>
          <div className="trust-card"><strong>{t('trustTitle')}</strong><p>{t('trustBody')}</p></div>
        </aside>
        {managing && project && <section className="workspace">
          <CacheManager key={JSON.stringify([path, project.revision, project.lock_sha256])}
            service={service} project={project} path={path} accepted={consent} language={language}
            selected={profile?.id} manifestPath={location?.manifest_path} onBack={() => {
              setCacheOpen(false);
              requestAnimationFrame(() => cacheButton.current?.focus());
            }} />
        </section>}
        {!managing && <section className="workspace" aria-live={building && !demo ? 'off' : 'polite'}>
          {building && !demo && profile && <BuildDashboard service={service} profile={profile} language={language}
            eco={eco} notify={notify} cancelling={cancelling} onCancel={cancel} />}
          <fieldset disabled={busy}>
          {step === 0 && <Section title={t('projectTitle')} help={demo ? t('demoHelp') : t('projectHelp')}>
            {initialService.mode === 'tauri' && <button className="text-button" onClick={() => { resetSource(); setPreview(!preview); }}>{demo ? t('returnLocal') : t('tryDemo')}</button>}
            <label className="field"><span>{demo ? t('demoProject') : t('projectLabel')}</span><input value={path} readOnly={demo} onChange={event => { resetSource(); setLocalPath(event.target.value); }} spellCheck={false} /></label>
            <button className="primary" onClick={inspect} disabled={busy || !path.trim()}>{t('inspect')}</button>
            {project && <div className={issue ? 'manifest' : 'success-panel'}><strong>{issue ? '!' : '✓'} {project.name}</strong><dl>
              <div><dt>{t('revision')}</dt><dd><code>{project.revision.slice(0, 12)}</code></dd></div>
              <div><dt>{t('flakeLock')}</dt><dd>{project.has_flake ? '✓' : '—'} / {project.has_lock ? '✓' : '—'}</dd></div>
              <div><dt>{t('lock')}</dt><dd><code>{project.lock_sha256 ? project.lock_sha256.slice(0, 16) + '…' : '—'}</code></dd></div>
            </dl>{issue && <p role="alert">{issue}</p>}</div>}
            {project && !issue && <label className="consent"><input type="checkbox" checked={consent} onChange={event => { setConsent(event.target.checked); setProfiles([]); setProfile(null); setIncremental(false); resetOutput(); }} /><span>{demo ? t('demoConsent') : t('consent')}</span></label>}
            {project && !issue && <button className="secondary" onClick={loadProfiles} disabled={!consent || busy}>{t('profiles')}</button>}
            {consent && profiles.length > 0 && <button className="primary" onClick={next}>{t('continue')}</button>}
          </Section>}
          {step === 1 && <Section title={t('profiles')} help={t('exportHelp')}>
            <div className="profile-grid">{profiles.map(item => <button key={item.id} className={'profile-card ' + (profile?.id === item.id ? 'selected' : '')} onClick={() => { resetOutput(); setIncremental(false); setProfile(item); }} aria-pressed={profile?.id === item.id}><span className="arch">{item.architecture} · {item.encoding}</span><strong>{item.name}</strong><span>{profileDescription(item)}</span><code>{item.target_attribute}</code><small>{item.kind === 'sd_card' ? t('directCard') : t('installerCard')}</small></button>)}</div>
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
                <input type="checkbox" checked={incremental} onChange={event => setIncremental(event.target.checked)} />
                <span><strong>{t('incrementalOption')}</strong><small>{t('incrementalHelp')}</small>
                  <code className="path">nixosConfigurations.{profile.id}.config.system.build.toplevel</code>
                </span>
              </label>}
            </div>}
            <button className="primary" onClick={build} disabled={busy || !consent}>{building ? t('building') : t('build')}</button>
            {manifest && <article className="manifest"><h3>{t('manifest')} · {manifest.profile_name}</h3><dl>
              <div><dt>{t('builder')}</dt><dd>{manifest.builder} {manifest.nix_version}</dd></div>
              <div><dt>{t('revision')}</dt><dd><code>{manifest.source_revision}</code></dd></div>
              <div><dt>{t('rawSize')}</dt><dd>{manifest.size_bytes.toLocaleString()} {t('bytes')}</dd></div>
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
            <Nav onBack={() => { resetOutput(); setIncremental(false); setStep(1); }} onNext={demo ? next : undefined} nextLabel={t('continue')} disabled={!manifest} t={t} />
          </Section>}
          {demo && step === 3 && <Section title={t('supportTitle')} help={t('supportHelp')}>
            <button className="secondary" onClick={loadDevices}>↻ {t('refresh')}</button>
            <div className="device-list">{inventory?.devices.map(device => {
              const eligibility = inventory.eligibility.find(item => item.device_id === device.identity.id);
              return <label key={device.identity.id} className={'device-row ' + (!eligibility?.eligible ? 'protected' : '')}><input type="radio" name="device" value={device.identity.id} checked={deviceId === device.identity.id} disabled={!eligibility?.eligible} onChange={() => selectDevice(device.identity.id)} /><span className="device-icon">▣</span><span><strong>{device.identity.model}</strong><small>{device.identity.id} · {device.identity.size_bytes.toLocaleString()} {t('bytes')} · inode {device.identity.inode}</small>{!eligibility?.eligible && <small role="alert">⛔ {t('protected')} : {eligibility?.reasons.join(', ')}</small>}</span><span className="status-text">{eligibility?.eligible ? '✓ ' + t('eligible') : '⛔ ' + t('protected')}</span></label>;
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
          </fieldset>
          {error && <div className="error-banner" role="alert"><strong>{t('operationRefused')} · {error}</strong><span>{t(recovery[error] ?? 'recovery')}</span>{diagnostic && <pre aria-label={t('diagnostic')}>{JSON.stringify(diagnostic, null, 2)}</pre>}</div>}
        </section>}
      </main>
    </div>
  );
}

const recovery: Record<string, MessageKey> = {
  invalid_project: 'projectHelp', consent_required: 'reinspect', builder_unavailable: 'installNix',
  build_failed: 'checkNix', ambiguous_output: 'checkOutput', cancelled: 'cancelled',
  eco_unavailable: 'ecoUnavailable',
  unsupported: 'imagerUnavailable', verification_failed: 'invalidImage', cancel_failed: 'cancelFailed',
};

function Section({ title, help, children }: { title: string; help: string; children: ReactNode }) {
  return <div className="section"><header className="section-header"><p className="eyebrow">NIXFLASH / WORKFLOW</p><h2>{title}</h2><p>{help}</p></header>{children}</div>;
}

function Nav({ onBack, onNext, nextLabel, disabled = false, t }: { onBack: () => void; onNext?: () => void; nextLabel?: string; disabled?: boolean; t: (key: MessageKey) => string }) {
  return <nav className="nav-buttons" aria-label={t('navigation')}><button className="text-button" onClick={onBack}>← {t('back')}</button>{onNext && <button className="primary" onClick={onNext} disabled={disabled}>{nextLabel} →</button>}</nav>;
}
