import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { DiagnosticReport, ImageManifest, Profile, ProjectSnapshot } from './contracts';
import { DemoService } from './services/demo';
import defaultService from './services';
import type { CopyReport, ExportLocation, InstallReport, Inventory, NixFlashService, OfflineBundle, WritePlan } from './services/types';
import { stepLabels, translate, type Language, type MessageKey } from './i18n';

interface AppProps { service?: NixFlashService }

const diagnosticCodes = ['invalid_project', 'consent_required', 'protected_device', 'confirmation_expired', 'bundle_incomplete', 'copy_failed'];

function diagnosticFor(message: string): DiagnosticReport {
  return {
    phase: message.includes('confirmation') ? 'confirmation' : 'export',
    code: diagnosticCodes.includes(message) ? message : 'copy_failed',
    action: message.includes('confirmation') ? 'reselect_target_and_confirm' : 'resume_with_new_operation',
    architecture: null,
    target_attribute: null,
  };
}

export default function App({ service = defaultService }: AppProps) {
  const [language, setLanguage] = useState<Language>('fr');
  const [step, setStep] = useState(0);
  const [path, setPath] = useState('/demo/nixflash');
  const [project, setProject] = useState<ProjectSnapshot | null>(null);
  const [consent, setConsent] = useState(false);
  const [synthetic, setSynthetic] = useState(true);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [profile, setProfile] = useState<Profile | null>(null);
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
  const [intention, setIntention] = useState<'direct' | 'installer'>('direct');
  const t = (key: MessageKey) => translate(language, key);
  const labels = useMemo(() => stepLabels(language), [language]);
  const profileDescription = (id: string) => {
    if (id === 'pi5-hdmi') return t('piHdmiDescription');
    if (id === 'pi5-tft') return t('piTftDescription');
    if (id === 'pc-uefi-installer') return t('pcDescription');
    return '';
  };

  useEffect(() => { document.documentElement.lang = language; }, [language]);

  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setDiagnostic(null);
    try {
      await operation();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'copy_failed';
      setError(message);
      setDiagnostic(diagnosticFor(message));
    } finally {
      setBusy(false);
    }
  };

  const inspect = () => run(async () => {
    const snapshot = await service.inspectProject(path);
    setProject(snapshot);
    setProfiles([]);
    setProfile(null);
    setManifest(null);
    setLocation(null);
  });

  const loadProfiles = () => run(async () => {
    if (!project) return;
    setProfiles(await service.listProfiles(path, consent, project.revision, project.lock_sha256));
  });

  const build = () => run(async () => {
    if (!profile || !project) return;
    const result = await service.buildAndExport(path, profile.id, consent, project.revision, project.lock_sha256, synthetic);
    setManifest(result);
    setLocation(await service.exportLocation(result));
  });

  const loadDevices = () => run(async () => {
    setInventory(await service.listDevices());
    setDeviceId('');
    setPlan(null);
    setPhrase('');
    setCopyReport(null);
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

  const next = () => {
    setError('');
    setDiagnostic(null);
    setStep(current => Math.min(4, current + 1));
    if (step === 2) void loadDevices();
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#main" aria-label="NixFlash"><span className="brand-mark">N</span><span>NixFlash</span></a>
        <div className="header-actions"><span className="demo-badge">◈ {service.mode === 'demo' ? t('demo') : t('tauriMode')}</span><button className="language-button" onClick={() => setLanguage(language === 'fr' ? 'en' : 'fr')}>{t('language')}</button></div>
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
        <section className="workspace" aria-live="polite">
          {step === 0 && <Section title={t('projectTitle')} help={t('projectHelp')}>
            <label className="field"><span>{t('projectLabel')}</span><input value={path} onChange={event => setPath(event.target.value)} spellCheck={false} /></label>
            <button className="primary" onClick={inspect} disabled={busy}>{t('inspect')}</button>
            {project && <div className="success-panel"><strong>✓ {project.name}</strong><dl>
              <div><dt>{t('revision')}</dt><dd><code>{project.revision.slice(0, 12)}</code></dd></div>
              <div><dt>{t('flakeLock')}</dt><dd>{project.has_flake ? '✓' : '—'} / {project.has_lock ? '✓' : '—'}</dd></div>
              <div><dt>{t('lock')}</dt><dd><code>{project.lock_sha256.slice(0, 16)}…</code></dd></div>
            </dl></div>}
            {project && <label className="consent"><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} /><span>{t('consent')}</span></label>}
            {project && <button className="secondary" onClick={loadProfiles} disabled={!consent || busy}>{t('profiles')}</button>}
            {profiles.length > 0 && <button className="primary" onClick={next}>{t('continue')}</button>}
          </Section>}
          {step === 1 && <Section title={t('profiles')} help={t('exportHelp')}>
            <div className="profile-grid">{profiles.map(item => <button key={item.id} className={'profile-card ' + (profile?.id === item.id ? 'selected' : '')} onClick={() => setProfile(item)} aria-pressed={profile?.id === item.id}><span className="arch">{item.architecture}</span><strong>{item.name}</strong><span>{profileDescription(item.id)}</span><small>{item.kind === 'sd_card' ? t('directCard') : t('installerCard')}</small></button>)}</div>
            <Nav onBack={() => setStep(0)} onNext={() => setStep(2)} nextLabel={t('continue')} disabled={!profile} t={t} />
          </Section>}
          {step === 2 && <Section title={t('exportTitle')} help={t('exportHelp')}>
            <label className="consent"><input type="checkbox" checked={synthetic} onChange={event => setSynthetic(event.target.checked)} /><span>{t('syntheticMode')}</span></label>
            <div className="warning"><span aria-hidden="true">!</span><div><strong>{synthetic ? t('syntheticOnly') : t('realBuildWarning')}</strong><p>{profile?.name} · {profile?.target_attribute}</p></div></div>
            <button className="primary" onClick={build} disabled={busy}>{busy ? t('building') : t('build')}</button>
            {manifest && <article className="manifest"><h3>{t('manifest')} · {manifest.profile_name}</h3><dl>
              <div><dt>{t('builder')}</dt><dd>{manifest.builder}</dd></div>
              <div><dt>{t('rawSize')}</dt><dd>{manifest.size_bytes.toLocaleString()} {t('bytes')}</dd></div>
              <div><dt>{t('imageHash')}</dt><dd><code className="hash">{manifest.sha256}</code></dd></div>
              {location && <div><dt>{t('localExport')}</dt><dd><code>{location.image_path}</code><br /><code>{location.manifest_path}</code><small>{t('localOnly')}</small></dd></div>}
            </dl></article>}
            <Nav onBack={() => setStep(1)} onNext={next} nextLabel={t('continue')} disabled={!manifest} t={t} />
          </Section>}
          {step === 3 && <Section title={t('supportTitle')} help={t('supportHelp')}>
            <div className="intention-switch"><button className={intention === 'direct' ? 'active' : ''} onClick={() => setIntention('direct')}>{t('directCard')}</button><button className={intention === 'installer' ? 'active' : ''} onClick={() => setIntention('installer')}>{t('installerCard')}</button></div>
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
            <Nav onBack={() => setStep(2)} onNext={() => { setIntention('installer'); setPlan(null); setPhrase(''); setSecondPhrase(''); setStep(4); void prepareBundle(); }} nextLabel={t('continue')} disabled={!copyReport && intention === 'direct'} t={t} />
          </Section>}
          {step === 4 && <Section title={t('installTitle')} help={t('installHelp')}>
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
            <Nav onBack={() => setStep(3)} t={t} />
          </Section>}
          {error && <div className="error-banner" role="alert"><strong>{t('operationRefused')} · {error}</strong><span>{t('recovery')}</span>{diagnostic && <pre aria-label={t('diagnostic')}>{JSON.stringify(diagnostic, null, 2)}</pre>}</div>}
        </section>
      </main>
    </div>
  );
}

function Section({ title, help, children }: { title: string; help: string; children: ReactNode }) {
  return <div className="section"><header className="section-header"><p className="eyebrow">NIXFLASH / WORKFLOW</p><h2>{title}</h2><p>{help}</p></header>{children}</div>;
}

function Nav({ onBack, onNext, nextLabel, disabled = false, t }: { onBack: () => void; onNext?: () => void; nextLabel?: string; disabled?: boolean; t: (key: MessageKey) => string }) {
  return <nav className="nav-buttons" aria-label={t('navigation')}><button className="text-button" onClick={onBack}>← {t('back')}</button>{onNext && <button className="primary" onClick={onNext} disabled={disabled}>{nextLabel} →</button>}</nav>;
}
