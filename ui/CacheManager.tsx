import { useEffect, useRef, useState } from 'react';
import { Compare, Storage, validComparison } from './CacheInsights';
import type { Comparison } from './CacheInsights';
import { cacheLabels } from './cacheLabels';
import type { Language } from './i18n';
import type { ProjectSnapshot } from './contracts';
import { canProtect } from './profiles';
import type { CacheRequest, NixFlashService } from './services/types';
import './CacheManager.css';

type Action = Exclude<CacheRequest['action'], 'progress'>;
type Change = Exclude<Action, 'list' | 'inspect_manifest' | 'verify' | 'compare' | 'check_key'>;
type Phase = keyof typeof cacheLabels.en.phase;
type Progress = { phase: Phase; complete: number; total: number };
type Failure = 'signature' | 'failedKey' | 'failedArchive' | 'unavailable';
type Version = { id: string; profile: string; revision: string; bytes: number };
type Origin = Omit<Version, 'id'> & { lock_sha256: string; fingerprint: string };
type Probe = { path: string; present: boolean; bytes: number; paths: number };
export type Entry = Version & Probe & {
  lock_sha256: string; protected: boolean; shared_bytes: number; exclusive_bytes?: number;
  elapsed_secs?: number; image_bytes?: number; image_free_bytes?: number; archive_bytes?: number; registered?: number;
};
export interface Catalog {
  comparison?: Comparison;
  shared_bytes?: number;
  archive_free_bytes?: number;
  key_state?: keyof typeof cacheLabels.en.keyStates;
  key_proof?: string;
  copied?: string;
  copy_failed?: boolean;
  entries: Entry[];
  archives: (Version & { file: string })[];
  key_path: string;
  created?: string;
  archive_dir: string;
  total_bytes: number;
  free_bytes: number;
  verified?: Version;
  fingerprint?: string;
  probe?: Probe;
  origin?: Origin;
}
interface Props {
  project: ProjectSnapshot;
  language: Language;
  path: string;
  accepted: boolean;
  service: NixFlashService;
  selected?: string;
  manifestPath?: string;
  onBack(): void;
  onBusy?(value: boolean): void;
}

const quantity = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0;
const simple = (id: string) => /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/.test(id);
const validProbe = (p: Probe) => p && typeof p.path === 'string' && typeof p.present === 'boolean'
  && quantity(p.bytes) && quantity(p.paths);
const digest = (s?: string) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const validSource = (v: Omit<Version, 'id'>) => v && typeof v.profile === 'string' && simple(v.profile)
  && typeof v.revision === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v.revision) && quantity(v.bytes);
const validVersion = (v: Version) => validSource(v) && digest(v.id);
const absolute = (path: string) => path.startsWith('/') && !/[\x00-\x1f]/.test(path);
const validArchive = (path: string) => absolute(path) && path.endsWith('.nfc');
const validManifest = (path: string) => absolute(path) && path.endsWith('.json');

function decode(raw: string, action: Action): Catalog | Failure {
  const c: Catalog & { error?: string; code?: string } = JSON.parse(raw);
  if (typeof c.error === 'string' && c.error) {
    if (action === 'restore' && c.code === 'signature') return 'signature';
    if (action === 'check_key' || action === 'restore_key') return 'failedKey';
    if (action === 'verify' || action === 'restore' || action === 'restore_admin') return 'failedArchive';
    return 'unavailable';
  }
  if (!quantity(c.total_bytes) || !quantity(c.free_bytes)
    || typeof c.key_path !== 'string' || typeof c.archive_dir !== 'string'
    || !Array.isArray(c.entries) || !c.entries.every(item => validVersion(item)
      && validProbe(item) && typeof item.protected === 'boolean' && quantity(item.shared_bytes)
      && digest(item.lock_sha256) && item.shared_bytes <= item.bytes
      && [item.exclusive_bytes, item.image_bytes, item.archive_bytes, item.registered, item.elapsed_secs, item.image_free_bytes]
        .every(value => value === undefined || quantity(value)))
    || !Array.isArray(c.archives) || !c.archives.every(item => validVersion(item)
      && typeof item.file === 'string' && validArchive(item.file))
    || (c.shared_bytes !== undefined && (!quantity(c.shared_bytes) || c.shared_bytes > c.total_bytes))
    || (c.archive_free_bytes !== undefined && !quantity(c.archive_free_bytes))
    || (c.key_state !== undefined && !Object.prototype.hasOwnProperty.call(cacheLabels.en.keyStates, c.key_state))
    || (action === 'check_key' && !digest(c.key_proof))
    || (action === 'compare' && (!c.comparison || !validComparison(c.comparison, c.entries)))
    || (action === 'inspect_manifest' && (!c.origin || !validSource(c.origin)
      || !digest(c.origin.lock_sha256) || !digest(c.origin.fingerprint)))
    || (action === 'probe' && (!c.probe || !validProbe(c.probe)))
    || (action === 'verify' && (!c.verified || !validVersion(c.verified)
      || !digest(c.fingerprint)))) {
    throw new Error('cache_response');
  }
  return c;
}

function operationToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
}

function human(bytes: number, language: Language) {
  const units = language === 'fr' ? ['o', 'Kio', 'Mio', 'Gio', 'Tio', 'Pio'] : ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const power = bytes === 0 ? 0 : Math.min(units.length - 1, Math.floor(Math.log2(bytes) / 10));
  return (bytes / (1024 ** power)).toLocaleString(language, { maximumFractionDigits: 2 }) + ' ' + units[power];
}

export default function CacheManager({ project, language, path, accepted, service, selected, manifestPath, onBack, onBusy }: Props) {
  const t = cacheLabels[language];
  const size = (n: number) => human(n, language);
  const profiles = project.profiles.filter(canProtect);
  const [profile, setProfile] = useState(profiles.find(p => p.id === selected)?.id ?? profiles[0]?.id ?? '');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [tab, setTab] = useState<'systems' | 'storage' | 'compare' | 'archives'>('systems');
  const [expanded, setExpanded] = useState(false);
  const [destination, setDestination] = useState('');
  const [backup, setBackup] = useState('');
  const [progress, setProgress] = useState<Progress>();
  const [admin, setAdmin] = useState(false);
  const [file, setFile] = useState('');
  const [byManifest, setByManifest] = useState(!profiles.length);
  const [manifest, setManifest] = useState(manifestPath ?? '');
  const [origin, setOrigin] = useState<Origin>();
  const [pending, setPending] = useState<{ action: Change; item?: Entry } | null>(null);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [done, setDone] = useState<Action>('list');
  const started = useRef(false);
  const running = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  const review = useRef<HTMLHeadingElement>(null);
  const probe = done === 'probe' ? catalog?.probe : undefined;
  const verified = done === 'verify' ? catalog?.verified : undefined;

  const run = async (action: Action, item?: Entry, target?: Entry) => {
    if (running.current || service.mode !== 'tauri' || !service.cacheAction || !accepted) return;
    if (action === 'archive' && (!item?.present || !item.protected)) return;
    const restoring = action === 'restore' || action === 'restore_admin';
    const keyAction = action === 'check_key' || action === 'restore_key';
    if (restoring && (!verified || !catalog?.fingerprint || (action === 'restore_admin' && !admin))) return;
    if (keyAction && (!absolute(backup) || (action === 'restore_key' && !catalog?.key_proof))) return;
    if (action === 'compare' && (!item || !target || item.profile !== target.profile || target.id === item.id)) return;
    const lookup = action === 'probe' || action === 'protect';
    const source = lookup && byManifest ? origin : undefined;
    if (action === 'inspect_manifest' && !validManifest(manifest)) return;
    if (lookup && byManifest && (!source || pending?.action !== action)) return;
    if (action === 'protect' && !probe?.present) return;
    if (action === 'release' && (!item || confirm !== item.id.slice(0, 8))) return;
    running.current = true;
    setBusy(true);
    onBusy?.(true);
    setAdmin(false);
    setProgress(undefined);
    setFailure(null);
    setDone('list');
    setOrigin(undefined);
    setPending(null);
    setConfirm('');
    title.current?.focus();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    try {
      const tracked = action === 'archive' || action === 'verify' || restoring;
      const token = tracked ? operationToken() : undefined;
      const request: CacheRequest = {
        action, accepted, path, revision: project.revision, lock_sha256: project.lock_sha256,
        id: item?.id ?? '',
        profile: lookup ? source?.profile ?? profile : '',
        file: source || action === 'inspect_manifest' ? manifest : keyAction ? backup :
          action === 'verify' || restoring ? file : action === 'archive' ? destination : '',
        confirm: source?.fingerprint ?? (action === 'release' ? confirm : restoring ? catalog?.fingerprint ?? '' :
          action === 'restore_key' ? catalog?.key_proof ?? '' : ''),
      };
      if (target || token || keyAction) request.target = target?.id ?? token ?? file;
      if (token) {
        const poll = async () => {
          try {
            const response = await service.cacheAction?.({ ...request, action: 'progress', id: '', confirm: '', file: '' });
            const p: Progress = JSON.parse(response ?? '{}');
            if (active && Object.prototype.hasOwnProperty.call(cacheLabels.en.phase, p.phase) &&
              quantity(p.complete) && quantity(p.total) && p.complete <= p.total) setProgress(p);
          } catch { /* Optional monitoring never overrides the final archive result. */ }
          if (active) timer = setTimeout(poll, 1200);
        };
        timer = setTimeout(poll, 1200);
      }
      const result = decode(await service.cacheAction(request), action);
      if (typeof result === 'string') {
        setFailure(result);
        if (result === 'signature') { setDone('verify'); setAdmin(true); }
        return;
      }
      setCatalog(result);
      if (action === 'inspect_manifest') setOrigin(result.origin);
      if (action === 'probe') setOrigin(source);
      setDone(action);
      if (action === 'archive') {
        setTab('archives');
        setDestination('');
        setFile(result.archives.find(a => a.id === item?.id && (!result.created || a.file === result.created))?.file ?? '');
      }
      if (action === 'restore_key') setBackup('');
      if (restoring) setTab('systems');
    } catch {
      // Raw Tauri errors may contain private paths. Never copy them into the report.
      setFailure('unavailable');
    } finally {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
      running.current = false;
      setBusy(false);
      onBusy?.(false);
    }
  };

  useEffect(() => {
    if (!started.current) {
      started.current = true;
      void run('list');
    }
  }, []);
  useEffect(() => { if (pending) review.current?.focus(); }, [pending]);

  const reset = () => {
    setAdmin(false);
    setDestination('');
    setOrigin(undefined);
    setPending(null);
    setConfirm('');
    setFailure(null);
    setDone('list');
  };
  const change = (action: Change, item?: Entry) => {
    setConfirm('');
    setPending({ action, item });
  };
  const choose = (value: string) => { reset(); setFile(value); };

  const pick = async (kind: 'file' | 'folder', caption: string, select: (path: string) => void) => {
    try {
      const value = await service.pickPath?.(kind, caption);
      if (value && absolute(value) && !running.current) select(value);
    } catch { setFailure('unavailable'); }
  };
  const browse = (caption: string, select: (path: string) => void) => service.pickPath &&
    <button className="secondary" aria-label={caption + ' · ' + t.chooseFile}
      onClick={() => void pick('file', caption, select)}>{t.chooseFile}</button>;
  const sourceDetails = origin && <>
    <strong>{origin.profile} · {t.imageSize} · {size(origin.bytes)}</strong>
    <code className="path">{manifest}</code>
    <code className="path">Git · {origin.revision}</code>
    <code className="path">flake.lock · {origin.lock_sha256}</code>
    <code className="path">{t.manifestHash} · {origin.fingerprint}</code>
  </>;

  return <div className="section cache">
    <div className="cache-row">
      <button className="text-button" disabled={busy} onClick={onBack}>← {t.back}</button>
      <button className="text-button" disabled={busy || !!pending} onClick={() => void run('list')}>↻ {t.refresh}</button>
    </div>
    <header className="section-header">
      <h2 tabIndex={-1} ref={title}>{t.title}</h2>
      <p>{project.name} · <code>{project.revision.slice(0, 12)}</code></p>
    </header>
    {busy && <div role="status" className="cache-progress">
      {progress ? t.phase[progress.phase] : t.working}
      {progress && progress.total > 0 && <>
        <progress value={progress.complete} max={progress.total} aria-label={t.phase[progress.phase]} />
        <small>{progress.complete.toLocaleString(language)} / {progress.total.toLocaleString(language)}</small>
      </>}
    </div>}
    {failure && <div role="alert" className="error-banner">{t[failure]}</div>}
    {!busy && !failure && t.done[done] && <p className="cache-ok" role="status">{t.done[done]}</p>}
    {done === 'archive' && catalog?.copy_failed && <p role="alert" className="error-banner">{t.copyFailed}</p>}
    {done === 'archive' && catalog?.copied && <p role="status">{t.copied} · <code>{catalog.copied}</code></p>}

    {catalog && pending && <section className="confirmation-panel">
      <h3 ref={review} tabIndex={-1}>{t.actions[pending.action]}</h3>
      <p>{t.effects[pending.action]}</p>
      {pending.item && <><strong>{pending.item.profile} · {size(pending.item.bytes)}</strong>
        <code className="path">{pending.item.revision}</code><code className="path">{pending.item.path}</code></>}
      {(pending.action === 'probe' || pending.action === 'protect') && sourceDetails}
      {pending.action === 'protect' && probe && <><strong>{origin?.profile ?? profile} · {size(probe.bytes)}</strong>
        <code className="path">{probe.path}</code></>}
      {pending.action === 'archive' && <>
        <code className="path">{catalog.archive_dir}</code><p>{t.keyHelp}</p>
        {service.pickPath && <button className="secondary"
          onClick={() => void pick('folder', t.destination, setDestination)}>{t.destination}</button>}
        {destination && <><code className="path">{destination}</code><p>{t.copyHelp}</p>
          <button className="text-button" onClick={() => setDestination('')}>{t.localOnly}</button></>}
      </>}
      {pending.action === 'restore_key' && <>
        <code className="path">{backup}</code>
        <code className="path">→ {catalog.key_path}</code>
      </>}
      {(pending.action === 'restore' || pending.action === 'restore_admin') && verified && <>
        <strong>{verified.profile} · {size(verified.bytes)}</strong>
        <code className="path">{file}</code><code className="path">{verified.revision}</code>
        <code className="path">SHA-256 · {catalog.fingerprint}</code><p>{t.warning}</p>
      </>}
      {pending.action === 'release' && pending.item && <label className="field">{t.releasePrompt}
        <code>{pending.item.id.slice(0, 8)}</code>
        <input value={confirm} maxLength={8} spellCheck={false} autoComplete="off"
          onChange={event => setConfirm(event.target.value)} />
      </label>}
      <button className={pending.action === 'release' ? 'danger' : 'primary'}
        disabled={busy || (pending.action === 'release' && confirm !== pending.item?.id.slice(0, 8))}
        onClick={() => void run(pending.action, pending.item)}>{pending.action === 'probe' ? t.trust : t.confirm}</button>
      <button className="secondary" onClick={() => { setPending(null); setConfirm(''); setDestination(''); title.current?.focus(); }}>{t.cancel}</button>
    </section>}

    {catalog && !pending && <fieldset disabled={busy}>
      <div className="cache-numbers">
        <div><span>{t.total}</span><strong>{size(catalog.total_bytes)}</strong></div>
        <div><span>{t.protected}</span><strong>{catalog.entries.filter(e => e.protected).length} / {catalog.entries.length}</strong></div>
        <div><span>{t.free} · {t.store}</span><strong>{size(catalog.free_bytes)}</strong></div>
      </div>
      <div className="intention-switch cache-tabs">
        {(['systems', 'storage', 'compare', 'archives'] as const).map(key =>
          <button key={key} className={tab === key ? 'active' : ''} aria-pressed={tab === key}
            onClick={() => { reset(); setTab(key); }}>{t[key]}
            {key === 'systems' && ' · ' + catalog.entries.length}
            {key === 'archives' && ' · ' + catalog.archives.length}</button>)}
      </div>
      {tab === 'storage' && <Storage catalog={catalog} size={size} language={language} />}
      {tab === 'compare' && <Compare catalog={catalog} size={size} language={language}
        onCompare={(left, right) => void run('compare', left, right)} />}
      {tab === 'systems' && <>
        {!catalog.entries.length && <p className="cache-empty">{t.empty}</p>}
        {catalog.entries.map(entry => <article key={entry.id} className="cache-panel">
          <div className="cache-row">
            <strong>{entry.profile} · <code>{entry.revision.slice(0, 12)}</code></strong>
            <span className={'cache-badge' + (entry.protected && entry.present ? ' held' : '')}>
              {!entry.present ? t.missing : entry.protected ? t.held : t.available}
            </span>
          </div>
          {entry.present && <>
            <div className="cache-row cache-volume"><strong>{size(entry.bytes)}</strong><small>{entry.paths.toLocaleString(language)} {t.paths}</small></div>
            <meter min={0} max={Math.max(entry.bytes, 1)} value={entry.shared_bytes} aria-label={t.shared} />
            <small>{size(entry.shared_bytes)} {t.shared}</small>
          </>}
          <details><summary>{t.details}</summary><code className="path">{entry.path}</code>
            <code className="path">Git · {entry.revision}</code>
            <code className="path">flake.lock · {entry.lock_sha256}</code></details>
          {entry.present && entry.protected && <button className="secondary" onClick={() => change('archive', entry)}>{t.actions.archive}</button>}
          {entry.protected ? <button className="text-button" onClick={() => change('release', entry)}>{t.actions.release}</button>
            : entry.present && <button className="secondary" onClick={() => change('pin', entry)}>{t.actions.pin}</button>}
        </article>)}
        {!!catalog.entries.length && <button className="secondary cache-disclosure"
          aria-expanded={expanded} aria-controls="cache-lookup" onClick={() => setExpanded(!expanded)}>
          {t.lookup} <span aria-hidden="true">{expanded ? '−' : '+'}</span>
        </button>}
        <div id="cache-lookup" hidden={!!catalog.entries.length && !expanded}>
        <section className="cache-panel">
          {!catalog.entries.length && <h3>{t.lookup}</h3>}
          <button className="secondary" aria-pressed={!byManifest}
            onClick={() => { reset(); setByManifest(false); }}>{t.byProfile}</button>
          <button className="secondary" aria-pressed={byManifest}
            onClick={() => { reset(); setByManifest(true); }}>{t.byManifest}</button>
          {byManifest ? <>
            <p className="cache-note">{t.manifestHelp}</p>
            <div className="cache-pick">
              <label className="field">{t.manifestPath}
                <input spellCheck={false} autoComplete="off" value={manifest}
                  onChange={event => { reset(); setManifest(event.target.value); }} />
              </label>
              {browse(t.manifestPath, value => { reset(); setManifest(value); })}
              <button className="primary" disabled={!validManifest(manifest)}
                onClick={() => void run('inspect_manifest')}>{t.readManifest}</button>
            </div>
            {origin && <div className="cache-result">
              {sourceDetails}
              {!probe && <button className="primary" onClick={() => change('probe')}>{t.actions.probe}</button>}
            </div>}
          </> : profiles.length ? <>
            <p className="cache-note">{t.lookupHelp}</p>
            <div className="cache-pick">
              <label className="field">{t.profile}
                <select value={profile} onChange={event => { reset(); setProfile(event.target.value); }}>
                  {profiles.map(item => <option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}
                </select>
              </label>
              <button className="primary" onClick={() => void run('probe')}>{t.inspect}</button>
            </div>
          </> : <p>{t.unsupported}</p>}
          {probe && <div role="status" className="cache-result">
            <strong>{probe.present ? t.found + ' · ' + size(probe.bytes) + ' · ' + probe.paths.toLocaleString(language) + ' ' + t.paths : t.notFound}</strong>
            <code className="path">{probe.path}</code>
            {probe.present && <button className="primary" onClick={() => change('protect')}>{t.actions.protect}</button>}
          </div>}
        </section>
        </div>
        <p className="cache-note">{t.summary}</p>
        <p className="cache-note">{t.holds}</p>
      </>}
      {tab === 'archives' && <>
        <div className="cache-panel">
          <strong>{t.archiveDir}</strong><code className="path">{catalog.archive_dir}</code>
          {service.openFolder && <button className="secondary" onClick={() => void service.openFolder?.(catalog.archive_dir)
            .catch(() => setFailure('unavailable'))}>{t.openFolder}</button>}
          <strong>{t.key}</strong><code className="path">{catalog.key_path}</code>
          {catalog.key_state && <strong>{t.keyStates[catalog.key_state]}</strong>}
          <p className="cache-note">{t.keyHelp}</p>
          {(catalog.key_state === 'missing' || catalog.key_state === 'new' || catalog.key_state === 'recover') && <section>
            <p>{t.keyGuide}</p>
            {browse(t.key, value => { reset(); setBackup(value); })}
            {backup && <><code className="path">{backup}</code>
              <button className="secondary" disabled={catalog.key_state !== 'missing' && !validArchive(file)}
                onClick={() => void run('check_key')}>{t.reviewKey}</button></>}
            {done === 'check_key' && catalog.key_proof &&
              <button className="primary" onClick={() => change('restore_key')}>{t.actions.restore_key}</button>}
          </section>}
        </div>
        <h3>{t.archiveList}</h3>
        {!catalog.archives.length && <p className="cache-empty">{t.emptyArchives}</p>}
        {!!catalog.archives.length && <p className="cache-note">{t.archiveHelp}</p>}
        {catalog.archives.map(item => {
          const entry = catalog.entries.find(e => e.id === item.id);
          const logical = entry?.present ? entry.bytes : verified?.id === item.id ? verified.bytes : undefined;
          return <div key={item.file} className="cache-row cache-panel">
          <div><strong>{item.profile} · <code>{item.revision.slice(0, 12)}</code> · {size(item.bytes)}</strong>
            <code className="path">{item.file}</code>
            <small>{t.total} · {logical === undefined ? t.unknown : size(logical)} · {t.archiveRatio} · {logical ?
              (item.bytes / logical).toLocaleString(language, { style: 'percent', maximumFractionDigits: 2 }) : t.unknown}</small></div>
          <button className="secondary" aria-pressed={file === item.file}
            onClick={() => choose(item.file)}>{file === item.file ? t.selected : t.pick}</button>
        </div>; })}
        <div className="cache-panel">
          <label className="field">{t.external}
            <input spellCheck={false} autoComplete="off" value={file} onChange={event => choose(event.target.value)} />
          </label>
          {browse(t.external, choose)}
          <button className="secondary" disabled={!validArchive(file)} onClick={() => void run('verify')}>{t.verify}</button>
          {verified && <div className="cache-result">
            <strong>{t.verified} · {verified.profile}</strong>
            <p>{t.size} · {size(verified.bytes)}</p>
            <code className="path">Git · {verified.revision}</code>
            <code className="path">SHA-256 · {catalog.fingerprint}</code>
            <button className="primary" onClick={() => change('restore')}>{t.actions.restore}</button>
            {admin && <button className="secondary" onClick={() => change('restore_admin')}>{t.actions.restore_admin}</button>}
          </div>}
        </div>
      </>}
    </fieldset>}
  </div>;
}
