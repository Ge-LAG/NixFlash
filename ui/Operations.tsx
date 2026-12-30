import { useEffect, useRef, useState } from 'react';
import { type Language, translate } from './i18n';
import { local, size } from './Workbench';
import { UsbWriter } from './UsbWriter';
import type { LifecycleProps } from './Lifecycle';
import { ActivityHistory } from './ActivityHistory';
import { Activity, Host } from './BuildDashboard';
import type { DesktopCommand, Job, Verified } from './services/desktop';

export function useOperations(command?: DesktopCommand) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [offline, setOffline] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [chosen, setChosen] = useState('');
  useEffect(() => {
    if (!command) return;
    let disposed = false;
    let timer: number;
    const poll = async () => {
      let delay = 4000;
      try {
        const data = await command('history', {});
        if (disposed) return;
        if (!Array.isArray(data)) throw new Error('history');
        setOffline(false);
        setJobs(data);
        if (data.some(item => item.state === 'running')) delay = 1500;
      } catch {
        if (!disposed) setOffline(true);
      }
      if (!disposed) timer = window.setTimeout(poll, delay);
    };
    void poll();
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [command, generation]);
  const refresh = () => setGeneration(value => value + 1);
  const active = jobs.find(job => job.state === 'running');
  return {
    active, jobs, offline, refresh, setChosen, command,
    selected: jobs.find(job => job.id === chosen) ?? active ?? jobs[0],
    follow(job: Job) {
      setJobs(previous => [job, ...previous.filter(entry => entry.id !== job.id)]);
      setChosen(job.id);
      refresh();
    },
  };
}

type Operations = ReturnType<typeof useOperations>;

function phaseLabel(phase: string, language: Language) {
  const l = local(language);
  const phases: Record<string, string> = {
    preparing: l('Préparation', 'Preparing'), evaluating: l('Évaluation', 'Evaluating'),
    downloading: l('Téléchargement', 'Downloading'), building: l('Construction Nix', 'Nix build'),
    imaging: l('Construction de l’image', 'Building the image'), compressing: l('Compression', 'Compressing'),
    exporting: l('Export', 'Exporting'), verifying: l('Vérification', 'Verifying'),
    protecting: l('Protection des composants', 'Protecting components'), archiving: l('Archivage', 'Archiving'),
    running: l('En cours', 'Running'), failed: l('Échec', 'Failed'),
    cancelled: l('Annulée', 'Cancelled'), interrupted: l('Interrompue', 'Interrupted'),
    succeeded: l('Terminée', 'Completed'),
  };
  return Object.prototype.hasOwnProperty.call(phases, phase) ? phases[phase] : phase;
}

const clock = (seconds: number) => [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds % 60)]
  .map(value => value.toString().padStart(2, '0')).join(':');

export function Follow({ job, language, onClick }: { job: Job; language: Language; onClick(): void }) {
  const l = local(language);
  return <button className="follow" onClick={onClick}>
    <span>{l('Suivre la construction', 'Follow build')} →</span>
    <strong>{job.profile}</strong>
    <code>{job.revision.slice(0, 10)} · {phaseLabel(job.events[job.events.length - 1]?.phase ?? job.status?.phase ?? job.state, language)}</code>
  </button>;
}

export function OperationsPanel({ operations, language, cancel, show, reopen, busy }: {
  operations: Operations; language: Language; cancel(id: string): void; show(job: Job): void;
  reopen(path: string): void; busy: boolean;
}) {
  const { jobs, selected, offline: stale } = operations;
  const [confirm, setConfirm] = useState('');
  const l = local(language);
  const running = selected?.state === 'running';
  const status = selected?.status;
  const last = selected?.events[selected.events.length - 1];
  const elapsed = Math.max(last?.elapsed ?? 0, status?.elapsed_secs ?? 0);
  return <section className="section build-monitor">
    <div className="build-row">
      <h2>{l('Opérations', 'Operations')}</h2>
      <button className="secondary" onClick={operations.refresh}>{translate(language, 'refresh')}</button>
    </div>
    {stale && <p className="warning" role="alert">{l('Actualisation impossible. Les informations affichées peuvent être anciennes.',
      'Unable to refresh. Information displayed may be stale.')}</p>}
    {!selected && !stale && <p>{l('Les constructions lancées depuis cette version apparaîtront ici.',
      'Builds started with this version will appear here.')}</p>}
    {selected && <>
      <label className="field">{l('Historique des constructions', 'Build history')}
        <select value={selected.id} onChange={event => {
          operations.setChosen(event.target.value);
          setConfirm('');
        }}>
          {jobs.map(job => <option value={job.id} key={job.id}>
            {new Date(job.started * 1000).toLocaleString(language)} · {job.profile} · {job.revision.slice(0, 10)} · {phaseLabel(job.state, language)} · {job.id.slice(-8)}
          </option>)}
        </select>
      </label>
      <div className="build-row">
        <h3>{selected.profile} · {selected.error === 'archive_failed'
            ? l('Archivage échoué', 'Archive failed') : phaseLabel(selected.state, language)}</h3>
        <div className="build-clock">{translate(language, 'elapsed')}<time>{clock(elapsed)}</time></div>
      </div>
      <code className="path">{selected.path}</code>
      {running && <div className="build-panel">
        <div className="build-state" role="status">{phaseLabel(last?.phase ?? status?.phase ?? 'running', language)}</div>
        {status ? <Activity language={language} activity={status.activity} /> : <p>{translate(language, 'waitingStatus')}</p>}
        {status?.activity.expected != null && status.activity.expected >= status.activity.built &&
          <p>{l('Reste estimé', 'Estimated remaining')} · {(status.activity.expected - status.activity.built).toLocaleString(language)}</p>}
      </div>}
      {running && status && <Host language={language} status={status} />}
      {selected.error && <p className="error-banner" role="alert">
        {selected.error === 'archive_failed' ? translate(language, 'archiveFailed') :
          l('Vérifiez les prérequis, la révision et l’espace disponible avant de recommencer.',
            'Check prerequisites, revision and available space before retrying.')}
        <code>{selected.error}</code>
      </p>}
      {selected.archive && <code className="path">{l('Archive locale', 'Local archive')} · {selected.archive}</code>}
      {selected.location && selected.manifest && <button className="primary" onClick={() => show(selected)}>
        {l('Vérifier et ouvrir l’image', 'Verify and open image')}
      </button>}
      {running ? last?.phase === 'archiving' ? <p role="status">
        {l('L’archivage en cours doit se terminer avant l’arrêt.', 'The ongoing archive must finish before stopping.')}
      </p> : confirm === selected.id ? <div className="warning">
        <div>
          <strong>{l('Arrêter cette construction ?', 'Stop this build?')}</strong>
          <p>{selected.profile} · <code>{selected.id}</code></p>
          <button className="secondary" onClick={() => setConfirm('')}>{l('Continuer', 'Keep building')}</button>
          <button className="danger" disabled={busy || stale} onClick={() => { setConfirm(''); cancel(selected.id); }}>
            {l('Confirmer l’arrêt', 'Confirm stop')}
          </button>
        </div>
      </div> : <button className="secondary" disabled={stale} onClick={() => setConfirm(selected.id)}>
        {translate(language, 'cancel')}
      </button> : <>
        <button className="secondary" onClick={() => reopen(selected.path)}>{l('Réinspecter le projet', 'Inspect project again')}</button>
        {selected.state !== 'succeeded' && <p className="subtle">
          {l('Relancez le profil après inspection. Nix peut réutiliser les résultats terminés. Une dérivation incomplète peut repartir du début.',
            'Start the profile again after inspection. Nix may reuse finished outputs. An incomplete derivation may restart from the beginning.')}
        </p>}
      </>}
      <details className="nf-card">
        <summary>{l('Journal local et détails', 'Local events and details')}</summary>
        <code className="path">{selected.id}</code>
        <code className="path">Git · {selected.revision}</code>
        <code className="path">flake.lock · {selected.lock_sha256}</code>
        <ol className="event-log">
          {selected.events.map((event, index) => <li key={index}><time>{clock(event.elapsed)}</time> {phaseLabel(event.phase, language)}</li>)}
        </ol>
      </details>
      <p className="subtle">{l('Les phases peuvent se chevaucher. Seules les observations transmises par le moteur sont affichées.',
        'Phases can overlap. Only observations reported by the engine are shown.')}</p>
    </>}
    {operations.command && <ActivityHistory command={operations.command} language={language} />}
  </section>;
}

export function ImagePanel({ language, image, choose, verify, imager, launched, folder, report, saved, cache, recorded, usb }: {
  usb?: LifecycleProps;
  language: Language; image: Verified | null; choose(): void; verify(): void; imager(trusted?: string): void; recorded: boolean;
  launched: boolean; folder(): void; report(): void; saved: string; cache?(): void;
}) {
  const [trusted, setTrusted] = useState('');
  const [copied, setCopied] = useState<string>();
  const { manifest: item, location } = image ?? {};
  const l = local(language);
  const t = (key: Parameters<typeof translate>[1]) => translate(language, key);
  const copy = async (sha: string) => {
    try { await navigator.clipboard.writeText(sha); setCopied(sha); }
    catch { setCopied('manual'); }
  };
  return <section className="section">
    <h2>{l('Images exportées', 'Exported images')}</h2>
    <p>{l('Sélectionnez le manifeste JSON ou son image brute. NixFlash contrôle les données avant de les afficher. Cette vérification ne prouve pas l’origine du fichier.',
      'Select the JSON manifest or its raw image. NixFlash checks the data before displaying it. Verification does not prove the file’s origin.')}</p>
    <button className="secondary" onClick={choose}>{l('Ouvrir un export', 'Open export')}</button>
    {item && location && <>
      <div className="success-panel">
        <strong>✓ {l('Image vérifiée', 'Verified image')} · {item.profile_name}</strong>
        <p>{item.architecture} · {size(item.size_bytes, language)} · {item.source_revision.slice(0, 12)}</p>
        <code className="path">{location.image_path}</code>
        <code className="hash path">{item.sha256}</code>
        <button className="secondary" onClick={() => void copy(item.sha256)}>{l('Copier le SHA-256', 'Copy SHA-256')}</button>
        <button className="secondary" onClick={verify}>{l('Revérifier', 'Verify again')}</button>
        <button className="secondary" onClick={folder}>{l('Ouvrir le dossier', 'Open folder')}</button>
        {copied === item.sha256 && <p role="status">{l('Empreinte copiée', 'Digest copied')}</p>}
        {copied === 'manual' && <p role="status">{l('Sélectionnez l’empreinte et utilisez Ctrl+C.', 'Select the digest and use Ctrl+C.')}</p>}
      </div>
      <details className="nf-card">
        <summary>{t('manifest')}</summary>
        <code className="path">{location.manifest_path}</code>
        {location.system_root && <code className="path">{location.system_root}</code>}
        <pre>{JSON.stringify(item, null, 2)}</pre>
      </details>
      <button className="secondary" onClick={report}>{l('Exporter un rapport anonymisé', 'Export redacted report')}</button>
      {saved && <code className="path" role="status">{saved}</code>}
      {cache && <button className="secondary" onClick={cache}>
        {l('Comparer, protéger ou archiver', 'Compare, protect or archive')}
      </button>}
      <p className="subtle">{l('Pour gérer les caches, inspectez le projet d’origine et approuvez sa révision. Le manifeste ne vaut pas autorisation.',
        'To manage caches, inspect the source project and approve its revision. A manifest is not consent.')}</p>
      {usb && image && item.builder === 'nix' && item.profile_kind === 'installer'
        && item.architecture === 'x86_64' && item.encoding === 'raw'
        && item.target_attribute === 'packages.x86_64-linux.installer' && location.image_path.endsWith('.iso')
        && <UsbWriter {...usb} image={image} recorded={recorded} key={item.sha256} />}
      {item.builder === 'nix' && item.profile_kind === 'sd_card' && item.architecture === 'aarch64' && <>
        <p>{t('imagerHelp')}</p>
        {!recorded && <label className="field">{l('Image absente de l’historique local. Saisissez une empreinte SHA-256 connue d’une source indépendante, sans recopier celle affichée ici.',
          'Image missing from local history. Enter a known SHA-256 from an independent source. Do not copy the displayed value.')}
          <input value={trusted} onChange={event => setTrusted(event.target.value)} autoComplete="off" spellCheck={false} />
        </label>}
        <button className="primary" disabled={!recorded && trusted.toLowerCase() !== item.sha256}
          onClick={() => imager(recorded ? undefined : trusted.toLowerCase())}>{t('openImager')}</button>
        {launched && <p role="status">{t('imagerRequested')}</p>}
      </>}
    </>}
  </section>;
}

// Window close is separate from task cancellation. Query the worker at the
// moment of closing instead of trusting an old dashboard snapshot.
export function CloseGuard({ command, language, locked, follow }: {
  command: DesktopCommand; language: Language; locked: boolean; follow(job: Job): void;
}) {
  const [prompt, setPrompt] = useState<Job | 'busy' | 'unknown'>();
  const dialog = useRef<HTMLDialogElement>(null);
  const isLocked = useRef(locked);
  isLocked.current = locked;
  const [failed, setFailed] = useState(false);
  const l = local(language);
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return;
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    let checking = false;
    void import('@tauri-apps/api/window').then(async api => {
      if (disposed) return;
      const stop = await api.getCurrentWindow().onCloseRequested(async event => {
        if (disposed) return;
        event.preventDefault();
        if (checking) return;
        checking = true;
        try {
          if (isLocked.current) { setPrompt('busy'); return; }
          const jobs = await command('history', {});
          const running = jobs.find(job => job.state === 'running');
          if (isLocked.current) setPrompt('busy');
          else if (running) setPrompt(running);
          else await command('quit', {});
        } catch { setPrompt('unknown'); }
        finally { checking = false; }
      });
      if (disposed) stop();
      else unsubscribe = stop;
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => { disposed = true; unsubscribe?.(); };
  }, [command]);
  useEffect(() => {
    if (prompt && !dialog.current?.open) dialog.current?.showModal();
    if (!prompt && dialog.current?.open) dialog.current.close();
  }, [prompt]);
  const job = typeof prompt === 'object' ? prompt : undefined;
  return <>
    {failed && <p role="alert" className="warning">{l('Contrôle de fermeture indisponible. Gardez cette fenêtre ouverte pendant les opérations.',
      'Close guard unavailable. Keep this window open during operations.')}</p>}
    <dialog ref={dialog} onCancel={() => setPrompt(undefined)} aria-labelledby="close-title">
      <h2 id="close-title">{l('Fermer NixFlash ?', 'Close NixFlash?')}</h2>
      {job && <p>{job.profile} · {job.id}</p>}
      {prompt === 'busy' && <p>{l('Attendez la fin de l’action en cours avant de quitter.', 'Wait for the current action to finish before quitting.')}</p>}
      {prompt === 'unknown' && <p>{l('Le suivi est indisponible. Une construction détachée peut continuer après la fermeture.',
        'Monitoring unavailable. A detached build may continue after closing.')}</p>}
      <button className="primary" onClick={() => setPrompt(undefined)}>{l('Revenir à l’application', 'Return to app')}</button>
      {prompt !== 'busy' && <button className="secondary" disabled={locked}
        onClick={() => void command('quit', {}).catch(() => setFailed(true))}>
        {l('Continuer en arrière-plan', 'Continue in background')}
      </button>}
      {job && <button className="secondary" onClick={() => { setPrompt(undefined); follow(job); }}>
        {job.events[job.events.length - 1]?.phase === 'archiving' ? l('Suivre l’archivage', 'Follow archive')
          : l('Suivre ou annuler la construction', 'View or cancel build')}
      </button>}
    </dialog>
  </>;
}
