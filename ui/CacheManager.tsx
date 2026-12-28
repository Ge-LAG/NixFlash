import { useEffect, useRef, useState } from 'react';
import { cacheLabels } from './cacheLabels';
import type { Language } from './i18n';
import type { ProjectSnapshot } from './contracts';
import type { CacheRequest, NixFlashService } from './services/types';
import './CacheManager.css';

type Action = CacheRequest['action'];
type Change = Exclude<Action, 'list' | 'inspect_manifest' | 'verify'>;
type Version = { id: string; profile: string; revision: string; bytes: number };
type Origin = Omit<Version, 'id'> & { lock_sha256: string; fingerprint: string };
type Probe = { path: string; present: boolean; bytes: number; paths: number };
type Entry = Version & Probe & { lock_sha256: string; protected: boolean; shared_bytes: number };
interface Catalog {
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

function decode(raw: string, action: Action): Catalog | string {
  const c: Catalog & { error?: string } = JSON.parse(raw);
  if (typeof c.error === 'string' && c.error) return c.error;
  if (!quantity(c.total_bytes) || !quantity(c.free_bytes)
    || typeof c.key_path !== 'string' || typeof c.archive_dir !== 'string'
    || !Array.isArray(c.entries) || !c.entries.every(item => validVersion(item)
      && validProbe(item) && typeof item.protected === 'boolean' && quantity(item.shared_bytes)
      && typeof item.lock_sha256 === 'string')
    || !Array.isArray(c.archives) || !c.archives.every(item => validVersion(item)
      && typeof item.file === 'string' && validArchive(item.file))
    || (action === 'inspect_manifest' && (!c.origin || !validSource(c.origin)
      || !digest(c.origin.lock_sha256) || !digest(c.origin.fingerprint)))
    || (action === 'probe' && (!c.probe || !validProbe(c.probe)))
    || (action === 'verify' && (!c.verified || !validVersion(c.verified)
      || !digest(c.fingerprint)))) {
    throw new Error('cache_response');
  }
  return c;
}

function human(bytes: number, language: Language) {
  const units = language === 'fr' ? ['o', 'Kio', 'Mio', 'Gio', 'Tio', 'Pio'] : ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const power = bytes === 0 ? 0 : Math.min(units.length - 1, Math.floor(Math.log2(bytes) / 10));
  return (bytes / (1024 ** power)).toLocaleString(language, { maximumFractionDigits: 2 }) + ' ' + units[power];
}

export default function CacheManager({ project, language, path, accepted, service, selected, manifestPath, onBack }: Props) {
  const t = cacheLabels[language];
  const size = (n: number) => human(n, language);
  const profiles = project.profiles.filter(p => simple(p.id));
  const [profile, setProfile] = useState(profiles.find(p => p.id === selected)?.id ?? profiles[0]?.id ?? '');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [archives, setArchives] = useState(false);
  const [file, setFile] = useState('');
  const [byManifest, setByManifest] = useState(!profiles.length);
  const [manifest, setManifest] = useState(manifestPath ?? '');
  const [origin, setOrigin] = useState<Origin>();
  const [pending, setPending] = useState<{ action: Change; item?: Entry } | null>(null);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<Action>('list');
  const started = useRef(false);
  const running = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  const review = useRef<HTMLHeadingElement>(null);
  const probe = done === 'probe' ? catalog?.probe : undefined;
  const verified = done === 'verify' ? catalog?.verified : undefined;

  const run = async (action: Action, item?: Entry) => {
    if (running.current || service.mode !== 'tauri' || !service.cacheAction || !accepted) return;
    if (action === 'archive' && (!item?.present || !item.protected)) return;
    if (action === 'restore' && (!verified || !catalog?.fingerprint)) return;
    const lookup = action === 'probe' || action === 'protect';
    const source = lookup && byManifest ? origin : undefined;
    if (action === 'inspect_manifest' && !validManifest(manifest)) return;
    if (lookup && byManifest && (!source || pending?.action !== action)) return;
    if (action === 'protect' && !probe?.present) return;
    if (action === 'release' && (!item || confirm !== item.id.slice(0, 8))) return;
    running.current = true;
    setBusy(true);
    setFailure(null);
    setDone('list');
    setOrigin(undefined);
    setPending(null);
    setConfirm('');
    title.current?.focus();
    try {
      const result = decode(await service.cacheAction({
        action, accepted, path, revision: project.revision, lock_sha256: project.lock_sha256,
        id: item?.id ?? '',
        profile: lookup ? source?.profile ?? profile : '',
        file: source || action === 'inspect_manifest' ? manifest : action === 'verify' || action === 'restore' ? file : '',
        confirm: source?.fingerprint ?? (action === 'release' ? confirm : action === 'restore' ? catalog?.fingerprint ?? '' : ''),
      }), action);
      if (typeof result === 'string') {
        setFailure(result);
        return;
      }
      setCatalog(result);
      if (action === 'inspect_manifest') setOrigin(result.origin);
      if (action === 'probe') setOrigin(source);
      setDone(action);
      if (action === 'archive') {
        setArchives(true);
        setFile(result.archives.find(a => a.id === item?.id && (!result.created || a.file === result.created))?.file ?? '');
      }
      if (action === 'restore') setArchives(false);
    } catch {
      // Raw Tauri errors may contain private paths. Never copy them into the report.
      setFailure('');
    } finally {
      running.current = false;
      setBusy(false);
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
    {busy && <div role="status" className="cache-progress">{t.working}</div>}
    {failure !== null && <div role="alert" className="error-banner">{failure || t.unavailable}</div>}
    {!busy && t.done[done] && <p className="cache-ok" role="status">{t.done[done]}</p>}

    {catalog && pending && <section className="confirmation-panel">
      <h3 ref={review} tabIndex={-1}>{t.actions[pending.action]}</h3>
      <p>{t.effects[pending.action]}</p>
      {pending.item && <><strong>{pending.item.profile} · {size(pending.item.bytes)}</strong>
        <code className="path">{pending.item.revision}</code><code className="path">{pending.item.path}</code></>}
      {(pending.action === 'probe' || pending.action === 'protect') && sourceDetails}
      {pending.action === 'protect' && probe && <><strong>{origin?.profile ?? profile} · {size(probe.bytes)}</strong>
        <code className="path">{probe.path}</code></>}
      {pending.action === 'archive' && <><code className="path">{catalog.archive_dir}</code><p>{t.keyHelp}</p></>}
      {pending.action === 'restore' && verified && <>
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
      <button className="secondary" onClick={() => { setPending(null); setConfirm(''); title.current?.focus(); }}>{t.cancel}</button>
    </section>}

    {catalog && !pending && <fieldset disabled={busy}>
      <div className="cache-numbers">
        <div><span>{t.total}</span><strong>{size(catalog.total_bytes)}</strong></div>
        <div><span>{t.protected}</span><strong>{catalog.entries.filter(e => e.protected).length} / {catalog.entries.length}</strong></div>
        <div><span>{t.free}</span><strong>{size(catalog.free_bytes)}</strong></div>
      </div>
      <p className="cache-note">{t.summary}</p>
      <div className="intention-switch">
        <button className={!archives ? 'active' : ''} aria-pressed={!archives}
          onClick={() => { reset(); setArchives(false); }}>{t.systems} · {catalog.entries.length}</button>
        <button className={archives ? 'active' : ''} aria-pressed={archives}
          onClick={() => { reset(); setArchives(true); }}>{t.archives} · {catalog.archives.length}</button>
      </div>
      {!archives && <>
        <section className="cache-panel">
          <h3>{t.lookup}</h3>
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
            <strong>{probe.present ? t.found + ' · ' + size(probe.bytes) + ' · ' + probe.paths + ' ' + t.paths : t.notFound}</strong>
            <code className="path">{probe.path}</code>
            {probe.present && <button className="primary" onClick={() => change('protect')}>{t.actions.protect}</button>}
          </div>}
        </section>
        <h3>{t.known}</h3>
        <p className="cache-note">{t.holds}</p>
        {!catalog.entries.length && <p className="cache-empty">{t.empty}</p>}
        {catalog.entries.map(entry => <article key={entry.id} className="cache-panel">
          <div className="cache-row">
            <strong>{entry.profile} · <code>{entry.revision.slice(0, 12)}</code></strong>
            <span className={'cache-badge' + (entry.protected && entry.present ? ' held' : '')}>
              {!entry.present ? t.missing : entry.protected ? t.held : t.available}
            </span>
          </div>
          {entry.present && <>
            <div className="cache-row cache-volume"><strong>{size(entry.bytes)}</strong><small>{entry.paths} {t.paths}</small></div>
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
      </>}
      {archives && <>
        <div className="cache-panel">
          <strong>{t.archiveDir}</strong><code className="path">{catalog.archive_dir}</code>
          <strong>{t.key}</strong><code className="path">{catalog.key_path}</code>
          <p className="cache-note">{t.keyHelp}</p>
        </div>
        <h3>{t.archiveList}</h3>
        {!catalog.archives.length && <p className="cache-empty">{t.emptyArchives}</p>}
        {catalog.archives.map(item => <div key={item.file} className="cache-row cache-panel">
          <div><strong>{item.profile} · <code>{item.revision.slice(0, 12)}</code> · {size(item.bytes)}</strong>
            <code className="path">{item.file}</code></div>
          <button className="secondary" aria-pressed={file === item.file}
            onClick={() => choose(item.file)}>{file === item.file ? t.selected : t.pick}</button>
        </div>)}
        <div className="cache-panel">
          <label className="field">{t.external}
            <input spellCheck={false} autoComplete="off" value={file} onChange={event => choose(event.target.value)} />
          </label>
          <button className="secondary" disabled={!validArchive(file)} onClick={() => void run('verify')}>{t.verify}</button>
          {verified && <div className="cache-result">
            <strong>{t.verified} · {verified.profile}</strong>
            <p>{t.size} · {size(verified.bytes)}</p>
            <code className="path">Git · {verified.revision}</code>
            <code className="path">SHA-256 · {catalog.fingerprint}</code>
            <button className="primary" onClick={() => change('restore')}>{t.actions.restore}</button>
          </div>}
        </div>
      </>}
    </fieldset>}
  </div>;
}
