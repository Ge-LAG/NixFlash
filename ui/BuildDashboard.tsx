import { useEffect, useRef, useState } from 'react';
import type { BuildStatus, Profile } from './contracts';
import { translate, type Language, type MessageKey } from './i18n';
import type { NixFlashService } from './services/types';
import './BuildDashboard.css';

type Props = {
  service: NixFlashService;
  profile: Profile;
  language: Language;
  eco: boolean;
  notify: boolean;
  cancelling: boolean;
  onCancel: () => void;
};

const phases = ['preparing', 'building', 'exporting', 'verifying'] as const;
const phaseLabel = { preparing: 'preparing', building: 'compiling', exporting: 'exporting', verifying: 'verifying' } as const;
const phaseHelp = { preparing: 'preparingHelp', exporting: 'exportingHelp', verifying: 'verifyingHelp' } as const;

// At most one outstanding IPC request. Discard its result if the job ended.
function useBuildStatus(service: NixFlashService) {
  const [status, setStatus] = useState<BuildStatus | null>();
  useEffect(() => {
    if (service.mode !== 'tauri' || !service.buildStatus) {
      setStatus(null);
      return;
    }
    let disposed = false;
    const readStatus = service.buildStatus.bind(service);
    const poll = async () => {
      const current = await readStatus().catch(() => null);
      if (disposed) return;
      setStatus(current ?? null);
      timeout = window.setTimeout(poll, 1500);
    };
    let timeout = window.setTimeout(poll, 250);
    return () => { disposed = true; window.clearTimeout(timeout); };
  }, [service]);
  return status;
}

function Elapsed({ seconds }: { seconds?: number }) {
  // Keep the clock running through gaps in telemetry, including background tabs.
  const start = useRef(performance.now());
  const [clock, setClock] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => {
      setClock(Math.floor((performance.now() - start.current) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (seconds !== undefined) {
      start.current = Math.min(start.current, performance.now() - seconds * 1000);
      setClock(previous => Math.max(previous, seconds));
    }
  }, [seconds]);
  const elapsed = Math.max(clock, seconds ?? 0);
  const parts = [Math.floor(elapsed / 3600), Math.floor(elapsed / 60) % 60, elapsed % 60];
  return <time role="timer" dateTime={'PT' + elapsed + 'S'}>{parts.map(v => String(v).padStart(2, '0')).join(':')}</time>;
}

export function Activity({ activity, language }: { activity: BuildStatus['activity']; language: Language }) {
  const { building, downloading, built, expected, component } = activity;
  const t = (key: MessageKey) => translate(language, key);
  const total = expected && expected >= built ? expected : null;
  if (!building && !downloading && !built && !total && !component) return <p>{t('noActivity')}</p>;
  return <>
    {component && <p>{t('component')} <code>{component}</code></p>}
    <dl className="build-grid">
      <div><dt>{t('activeBuilds')}</dt><dd>{building.toLocaleString(language)}</dd></div>
      <div><dt>{t('downloads')}</dt><dd>{downloading.toLocaleString(language)}</dd></div>
      <div><dt>{t('built')}</dt><dd>{built.toLocaleString(language)}{total !== null && ' / ' + total.toLocaleString(language)}</dd></div>
    </dl>
    {total !== null && <>
      <progress value={built} max={total} aria-label={t('built')} aria-describedby="estimate-help" />
      <small id="estimate-help">{t('estimate')}</small>
    </>}
  </>;
}

export function Host({ status, language }: { status: BuildStatus; language: Language }) {
  const t = (key: MessageKey) => translate(language, key);
  const { host, profile } = status;
  const energy = profile === 'power-saver' ? t('saver') : profile === 'balanced' ? t('balanced')
    : profile === 'performance' ? t('performance') : t('unknown');
  const number = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
  const metric = (value: number | null, unit: string) => value === null
    ? <small>{t('unknown')}</small> : number.format(value) + ' ' + unit;
  const gib = (bytes: number) => number.format(bytes / 2 ** 30);
  return <section className="build-host" aria-labelledby="host-heading">
    <div className="build-row">
      <h3 id="host-heading">{t('host')}</h3>
      <span>{t('energy')} · <strong>{energy}</strong></span>
    </div>
    <dl className="build-grid">
      <div><dt>{t('cpu')}</dt><dd>{metric(host.cpu_percent, '%')}</dd></div>
      <div><dt>{t('temperature')}</dt><dd>{metric(host.temperature_c, '°C')}</dd></div>
      <div><dt>{t('memory')}</dt><dd>{host.memory_used_bytes === null ? <small>{t('unknown')}</small>
        : gib(host.memory_used_bytes) + (host.memory_total_bytes ? ' / ' + gib(host.memory_total_bytes) : '') + ' ' + t('gib')}</dd></div>
      {host.disk_free_bytes != null &&
        <div><dt>{language === 'fr' ? 'Disque libre' : 'Free disk'}</dt><dd>{gib(host.disk_free_bytes)} {t('gib')}</dd></div>}
      {host.network_rx_bps != null && host.network_tx_bps != null &&
        <div><dt>{language === 'fr' ? 'Réseau reçu / envoyé' : 'Network in / out'}</dt>
          <dd>{number.format(host.network_rx_bps / 1024)} / {number.format(host.network_tx_bps / 1024)} {language === 'fr' ? 'Kio/s' : 'KiB/s'}</dd>
        </div>}
      {host.power_source === 'amdgpu' && host.power_w !== null &&
        <div><dt>{t('amdPower')}</dt><dd>{metric(host.power_w, 'W')}</dd></div>}
    </dl>
  </section>;
}

export default function BuildDashboard({ service, profile, language, cancelling, onCancel, eco, notify }: Props) {
  const t = (key: MessageKey) => translate(language, key);
  const status = useBuildStatus(service);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const current = status ? phases.indexOf(status.phase) : -1;
  const showEco = (eco || status?.eco_requested) && !status?.eco_active;
  return <div className="section build-monitor">
    <header className="build-row">
      <div>
        <p className="eyebrow">{t('dashboard')}</p>
        <h2 tabIndex={-1} ref={heading}>{profile.name}</h2>
      </div>
      <div className="build-clock">{t('elapsed')}<Elapsed seconds={status?.elapsed_secs} /></div>
    </header>
    <div className="build-row">
      <code>{profile.target_attribute}</code>
      {service.cancelBuild && <button className="secondary" onClick={onCancel} disabled={cancelling}>
        {cancelling ? t('cancelling') : t('cancel')}
      </button>}
    </div>
    <div className="build-panel">
      <div className="build-state" role="status">{cancelling ? t('cancelling') : status
        ? t(phaseLabel[status.phase]) : t(status === null ? 'noStatus' : 'waitingStatus')}</div>
      {status && <>
        <ol className="build-phases" aria-label={t('progression')}>
          {phases.map((phase, index) => <li key={phase} aria-current={index === current ? 'step' : undefined}
            className={index < current ? 'complete' : undefined}>
            <span aria-hidden="true">{index < current ? '✓' : index + 1}</span> {t(phaseLabel[phase])}
          </li>)}
        </ol>
        {status.phase === 'building' ? <Activity activity={status.activity} language={language} />
          : <p>{t(phaseHelp[status.phase])}</p>}
      </>}
    </div>
    {status && <Host status={status} language={language} />}
    {showEco && <p className="build-eco" role="status">{t(status === undefined || status?.phase === 'preparing' ? 'ecoPending' : 'ecoUnconfirmed')}</p>}
    {notify && <small>{t('notifyRequested')}</small>}
  </div>;
}
