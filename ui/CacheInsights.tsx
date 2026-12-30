import { useState } from 'react';
import { cacheLabels } from './cacheLabels';
import type { Language } from './i18n';
import type { Catalog, Entry } from './CacheManager';

type Group = { count: number; bytes: number; paths: string[] };
export interface Comparison {
  baseline: string;
  target: string;
  lock_changed: boolean;
  shared: Group;
  added: Group;
  removed: Group;
  delta_bytes: number;
  reuse_fraction: number | null;
  shared_path_fraction: number;
}

export function validComparison(pair: Comparison, rows: Entry[]) {
  const valid = (n: number) => Number.isSafeInteger(n) && n >= 0;
  const fraction = (n: number) => Number.isFinite(n) && n >= 0 && n <= 1;
  const left = rows.find(row => row.id === pair.baseline);
  const right = rows.find(row => row.id === pair.target);
  return !!left?.present && !!right?.present && left.id !== right.id && left.profile === right.profile
    && pair.lock_changed === (left.lock_sha256 !== right.lock_sha256)
    && [pair.shared, pair.added, pair.removed].every(group => group && valid(group.bytes)
      && Array.isArray(group.paths) && group.count === group.paths.length
      && group.paths.every(path => typeof path === 'string' && path.startsWith('/nix/store/')))
    && left.bytes === pair.shared.bytes + pair.removed.bytes
    && right.bytes === pair.shared.bytes + pair.added.bytes
    && left.paths === pair.shared.count + pair.removed.count
    && right.paths === pair.shared.count + pair.added.count
    && pair.delta_bytes === right.bytes - left.bytes
    && (pair.reuse_fraction === null || fraction(pair.reuse_fraction)) && fraction(pair.shared_path_fraction);
}

interface Props {
  catalog: Catalog;
  language: Language;
  size: (n: number) => string;
}

export function Storage({ catalog, language, size }: Props) {
  const t = cacheLabels[language];
  const bytes = (n?: number) => n === undefined ? t.unknown : size(n);
  const rows = [...catalog.entries].reverse();
  const exclusive = (entry: Entry) => entry.exclusive_bytes ?? entry.bytes - entry.shared_bytes;
  const segments = [
    { label: t.common, value: catalog.shared_bytes },
    ...rows.filter(e => e.present).map(e => ({ label: e.revision.slice(0, 10), value: exclusive(e) })),
  ];
  const width = (n = 0) => 100 * n / Math.max(catalog.total_bytes, 1);
  const archiveSum = catalog.archives.reduce((sum, item) => sum + item.bytes, 0);
  return <section className="cache-insights">
    <h3>{t.measured}</h3>
    {!rows.length && <p className="cache-empty">{t.empty}</p>}
    {!!rows.length && <>
      {catalog.total_bytes > 0 && catalog.shared_bytes !== undefined &&
        <svg role="img" aria-label={t.measured} viewBox="0 0 100 4" preserveAspectRatio="none" className="cache-chart">
          {segments.map((part, i) => <rect key={i} x={width(segments.slice(0, i).reduce((sum, s) => sum + (s.value ?? 0), 0))}
            y="0" width={width(part.value)} height="4" fill={i === 0 ? 'var(--accent)' : i % 2 ? 'var(--accent-2)' : '#d09c4d'}>
            <title>{part.label} · {bytes(part.value)}</title>
          </rect>)}
        </svg>}
      <div className="cache-numbers">
        <div><span>{t.common}</span><strong>{bytes(catalog.shared_bytes)}</strong></div>
        <div><span>{t.archiveTotal}</span><strong>{size(archiveSum)}</strong></div>
        <div><span>{t.free} · {t.archives}</span><strong>{bytes(catalog.archive_free_bytes)}</strong></div>
      </div>
      <p className="cache-note">{t.storageHelp}</p>
      <div className="cache-grid" tabIndex={0} role="region" aria-label={t.measured}>
        <table>
          <caption>{t.measured} · {t.common} {bytes(catalog.shared_bytes)} · {t.total} {size(catalog.total_bytes)}</caption>
          <thead><tr>{[t.version, t.exclusive, t.image, t.latestArchive, t.free + ' · ' + t.image].map(label =>
            <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{rows.map(row => <tr key={row.id}>
            <th scope="row">{row.profile} · {row.revision.slice(0, 10)}</th>
            <td>{row.present ? size(exclusive(row)) : t.missing}</td>
            <td>{bytes(row.image_bytes)}</td><td>{bytes(row.archive_bytes)}</td><td>{bytes(row.image_free_bytes)}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <h3>{t.timeline}</h3>
      <p className="cache-note">{t.timelineHelp}</p>
      {rows.map(row => <div className="cache-point" key={row.id}>
        <span>{row.registered ? new Date(row.registered * 1000).toLocaleDateString(language) : t.unknown}
          {' · '}{row.profile} <code>{row.revision.slice(0, 10)}</code></span>
        {row.present && <meter aria-label={row.profile + ' · ' + row.revision} min={0} max={Math.max(1, catalog.total_bytes)}
          value={row.bytes} />}
        <strong>{row.present ? size(row.bytes) : t.missing}</strong>
      </div>)}
    </>}
  </section>;
}

export function Compare({ catalog, language, size, onCompare }: Props & { onCompare(a: Entry, b: Entry): void }) {
  const t = cacheLabels[language];
  const rows = catalog.entries;
  const [base, setBase] = useState(rows[1]?.id ?? rows[0]?.id ?? '');
  const [target, setTarget] = useState(rows[0]?.id ?? '');
  const left = rows.find(e => e.id === base);
  const right = rows.find(e => e.id === target);
  const match = left && right && left.id !== right.id && left.profile === right.profile;
  const ready = match && left.present && right.present;
  const data = catalog.comparison;
  const result = ready && data?.baseline === base && data.target === target ? data : undefined;
  const count = (n: number) => n.toLocaleString(language);
  const bytes = (n?: number) => n === undefined ? t.unknown : size(n);
  const duration = (n?: number) => n === undefined ? t.unknown : count(n) + ' ' + t.seconds;
  const percent = (n: number | null) => n === null ? t.unknown :
    n.toLocaleString(language, { style: 'percent', maximumFractionDigits: 2 });
  const difference = (a: number | undefined, b: number | undefined, format: (n: number) => string) =>
    a === undefined || b === undefined ? t.unknown : (a === b ? '' : a > b ? '−' : '+') + format(Math.abs(b - a));
  const select = (name: string, value: string, set: (value: string) => void) => <label className="field">{name}
    <select value={value} onChange={event => set(event.target.value)}>
      {rows.map(e => <option key={e.id} value={e.id}>{e.profile} · {e.revision.slice(0, 12)} · {e.id.slice(0, 8)}
        {!e.present && ' · ' + t.missing}</option>)}
    </select></label>;

  return <section className="cache-insights">
    <h3>{t.compare}</h3>
    {!rows.length ? <p className="cache-empty">{t.empty}</p> : <>
      <div className="cache-pick">
        {select(t.baseline, base, setBase)}
        {select(t.target, target, setTarget)}
        <button className="primary" disabled={!ready} onClick={() => left && right && ready && onCompare(left, right)}>{t.compareNow}</button>
      </div>
      {!ready && <p role="status">{match ? t.unavailableSystem : t.sameProfile}</p>}
      {left && right && <div className="cache-grid" tabIndex={0} role="region" aria-label={t.compare}>
        <table>
          <caption>{left.lock_sha256 === right.lock_sha256 ? t.identicalLock : t.lockChanged}</caption>
          <thead><tr><th scope="col">{t.version}</th><th scope="col">{t.baseline}</th><th scope="col">{t.target}</th>
            <th scope="col">{t.difference}</th></tr></thead>
          <tbody>
            <tr><th scope="row">{t.profile}</th><td>{left.profile}</td><td>{right.profile}</td><td>—</td></tr>
            <tr><th scope="row">Git</th><td><code>{left.revision}</code></td><td><code>{right.revision}</code></td><td>—</td></tr>
            <tr><th scope="row">flake.lock</th><td><code>{left.lock_sha256}</code></td><td><code>{right.lock_sha256}</code></td>
              <td>{left.lock_sha256 === right.lock_sha256 ? '=' : '≠'}</td></tr>
            <tr><th scope="row">{t.paths}</th><td>{left.present ? count(left.paths) : t.missing}</td>
              <td>{right.present ? count(right.paths) : t.missing}</td>
              <td>{ready ? difference(left.paths, right.paths, count) : t.unknown}</td></tr>
            <tr><th scope="row">{t.total}</th><td>{left.present ? size(left.bytes) : t.missing}</td>
              <td>{right.present ? size(right.bytes) : t.missing}</td>
              <td>{ready ? difference(left.bytes, right.bytes, size) : t.unknown}</td></tr>
            <tr><th scope="row">{t.image}</th><td>{bytes(left.image_bytes)}</td><td>{bytes(right.image_bytes)}</td>
              <td>{match ? difference(left.image_bytes, right.image_bytes, size) : t.unknown}</td></tr>
            <tr><th scope="row">{t.latestArchive}</th><td>{bytes(left.archive_bytes)}</td><td>{bytes(right.archive_bytes)}</td>
              <td>{match ? difference(left.archive_bytes, right.archive_bytes, size) : t.unknown}</td></tr>
            <tr><th scope="row">{t.duration}</th><td>{duration(left.elapsed_secs)}</td><td>{duration(right.elapsed_secs)}</td>
              <td>{match ? difference(left.elapsed_secs, right.elapsed_secs, duration) : t.unknown}</td></tr>
          </tbody>
        </table>
      </div>}
      {result && <div className="cache-panel" role="status">
        <div className="cache-numbers">
          <div><span>{t.reuse}</span><strong>{size(result.shared.bytes)} · {percent(result.reuse_fraction)}</strong></div>
          <div><span>{t.overlap}</span><strong>{percent(result.shared_path_fraction)}</strong></div>
        </div>
        <p className="cache-note">{t.reuseHelp}</p>
        {(['shared', 'added', 'removed'] as const).map(key => <details key={key}>
          <summary>{key === 'shared' ? t.common : t[key]} · {count(result[key].count)} {t.paths} · {size(result[key].bytes)}</summary>
          <pre tabIndex={0}>{result[key].paths.join('\n')}</pre>
        </details>)}
      </div>}
    </>}
  </section>;
}
