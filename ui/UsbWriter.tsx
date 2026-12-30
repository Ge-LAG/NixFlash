import { useEffect, useRef, useState } from 'react';
import { Confirmation, type LifecycleProps, quantity, useLifecycle } from './Lifecycle';
import { local, size } from './Workbench';
import type { Verified } from './services/desktop';

interface Drive {
  id: string; node: string; model: string; serial_end: string; bytes: number; partitions: number;
}
interface Plan {
  token: string; phrase: string; target: Drive; sha256: string; bytes: number; seconds: number;
}
type Stage = 'check' | 'authorize' | 'write' | 'sync' | 'readback';
interface Progress { phase: Stage; done: number; total: number }

export function UsbWriter({ image, recorded, ...props }: LifecycleProps & { image: Verified; recorded: boolean }) {
  const { perform, command, issue } = useLifecycle(props);
  const { language, busy } = props;
  const l = local(language);
  const { sha256, size_bytes: bytes } = image.manifest;
  const [inventory, setInventory] = useState<{ drives: Drive[]; blocked: number }>();
  const [selection, select] = useState('');
  const [trusted, trust] = useState('');
  const [plan, review] = useState<Plan>();
  const [active, setActive] = useState('');
  const [progress, setProgress] = useState<Progress>();
  const [success, setSuccess] = useState<Drive>();
  const [step, setStep] = useState('');
  const submitting = useRef(false);
  const target = inventory?.drives.find(drive => drive.id === selection);
  const valid = recorded || trusted.toLowerCase() === sha256;
  const phases = {
    check: l('Relecture de l’ISO', 'Rechecking ISO'),
    authorize: l('Autorisation système et verrouillage de la clé', 'System authorization and exclusive access'),
    write: l('Écriture de la clé', 'Writing USB drive'),
    sync: l('Synchronisation du support', 'Flushing the drive'),
    readback: l('Vérification des données relues', 'Verifying USB data'),
  };
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: number;
    const poll = async () => {
      try {
        const p = await command('lifecycle', { area: 'usb', action: 'progress', token: active });
        if (!stopped && p.token === active && typeof p.phase === 'string'
          && Object.prototype.hasOwnProperty.call(phases, p.phase) && p.total === bytes
          && typeof p.done === 'number' && p.done >= 0 && p.done <= bytes) {
          setProgress({ phase: p.phase as Stage, done: p.done, total: bytes });
        }
      } catch { /* Only the terminal write response can report success. */ }
      if (!stopped) timer = window.setTimeout(poll, 1200);
    };
    void poll();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [command, active, bytes]);

  const scan = () => perform(async () => {
    setSuccess(undefined);
    review(undefined);
    select('');
    setInventory(undefined);
    if (plan) await command('lifecycle', { area: 'usb', action: 'dismiss', token: plan.token });
    setStep(l('Recherche des clés amovibles…', 'Looking for removable drives…'));
    try {
      const result = await command('lifecycle', { area: 'usb', action: 'list' });
      if (!Array.isArray(result.drives) || typeof result.blocked !== 'number') throw new Error('usb_service');
      setInventory({ drives: result.drives, blocked: result.blocked });
    } finally { setStep(''); }
  });

  const preview = () => perform(async () => {
    if (!target || target.bytes < bytes || !valid) return;
    review(undefined);
    setStep(l('Vérification de l’ISO et de la clé…', 'Checking ISO and USB drive…'));
    try {
      const result = await command('lifecycle', {
        area: 'usb', action: 'preview', file: image.location.image_path, target: target.id,
        expected: image.manifest, sha256, trusted_sha256: recorded ? undefined : trusted.toLowerCase(),
      }) as unknown as Plan;
      if (!/^[a-f0-9]{64}$/.test(result.token) || result.target?.id !== target.id
        || result.phrase !== 'USB ' + result.token.slice(0, 8).toUpperCase()
        || result.sha256 !== sha256 || result.bytes !== bytes || result.seconds !== 300) throw new Error('usb_changed');
      review(result);
    } finally { setStep(''); }
  });

  const write = () => perform(async () => {
    if (!plan || !valid || plan.target.id !== selection || submitting.current) return;
    submitting.current = true;
    review(undefined);
    setProgress(undefined);
    setActive(plan.token);
    try {
      const result = await command('lifecycle', {
        area: 'usb', action: 'write', token: plan.token, confirm: plan.phrase,
      });
      if (result.readback !== true || result.sha256 !== sha256 || result.bytes !== bytes
        || (result.target as Drive | undefined)?.id !== plan.target.id) throw new Error('usb_incomplete');
      setSuccess(plan.target);
    } finally {
      setActive('');
      setProgress(undefined);
      select('');
      setInventory(undefined);
      submitting.current = false;
    }
  });

  const describe = (d: Drive) => [d.model, d.node, quantity(d.bytes, language),
    l('Série', 'Serial') + ' …' + d.serial_end, d.partitions + ' partition(s)'].join(' · ');
  return <section className="nf-card usb-writer" aria-labelledby="usb-title">
    <h3 id="usb-title">{l('Clé d’installation USB', 'USB installation drive')} · UEFI x86-64</h3>
    <p>{l('Débranchez les disques de sauvegarde. Branchez une clé dédiée et démontez ses volumes sans la retirer. La création de la clé n’installe rien sur le PC.',
      'Disconnect backup disks. Insert a dedicated flash drive and unmount its volumes without removing it. Creating the drive does not install anything on the PC.')}</p>
    {!recorded && !active && !success && <label className="field">{l('Export absent de l’historique. Saisissez un SHA-256 obtenu indépendamment de ce fichier.',
      'Export missing from history. Enter a SHA-256 obtained independently of this file.')}
      <input disabled={!!plan} value={trusted} onChange={event => { trust(event.target.value.trim()); review(undefined); }}
        autoComplete="off" spellCheck={false} />
    </label>}
    {!active && <button className="primary" disabled={busy || !valid} onClick={scan}>
      {inventory ? l('Actualiser les clés', 'Refresh drives') : l('Préparer une clé USB', 'Prepare USB drive')}
    </button>}
    {step && <p role="status">{step}</p>}
    {inventory && !active && <>
      {(inventory.blocked > 0 || !inventory.drives.length) && <p className="subtle">
        {l('Clés admissibles', 'Eligible drives')} · {inventory.drives.length} · {l('Supports USB exclus', 'USB disks excluded')} · {inventory.blocked}.
        {' '}{l('Un support monté, protégé, fixe ou non identifiable est refusé.', 'Mounted, protected, fixed or unidentifiable disks are refused.')}
      </p>}
      {inventory.drives.length > 0 && <fieldset className="usb-options">
        <legend>{l('Quel support effacer ?', 'Which drive should be erased?')}</legend>
        {inventory.drives.map(drive => <label key={drive.id} className="consent">
          <input type="radio" name="usb-target" value={drive.id} checked={drive.id === selection}
            disabled={busy || !!plan || drive.bytes < bytes} onChange={() => { select(drive.id); review(undefined); }} />
          <span>{describe(drive)}{drive.bytes < bytes && <strong> · {l('Capacité insuffisante', 'Too small')}</strong>}</span>
        </label>)}
      </fieldset>}
      {target && !plan && <button className="secondary" disabled={busy || !valid} onClick={preview}>
        {l('Contrôler la sélection', 'Review selection')}
      </button>}
    </>}
    {plan && target && valid && <Confirmation key={plan.token} language={language} phrase={plan.phrase}
      dismiss={() => perform(async () => {
        review(undefined);
        await command('lifecycle', { area: 'usb', action: 'dismiss', token: plan.token });
      })} confirm={write}
      title={l('Effacer la clé et écrire l’ISO', 'Erase drive and write ISO')}
      explanation={describe(target) + ' — ' + image.manifest.profile_name + ' · ' + size(bytes, language) + '. ' +
        l('Toutes les partitions et données de cette clé peuvent être perdues. Vérifiez le modèle et la capacité. Confirmation valable 5 minutes.',
          'All partitions and data on this drive may be lost. Check the model and capacity. Confirm within 5 minutes.')} />}
    {active && <div role="status">
      <strong>{phases[progress?.phase ?? 'check']}</strong>
      <p>{target?.model} · {target?.node} · {l('Ne retirez pas la clé. Gardez cette fenêtre ouverte.',
        'Keep this drive connected and this window open.')}</p>
      {progress && ['write', 'readback'].includes(progress.phase)
        ? <progress aria-label={phases[progress.phase]} value={progress.done} max={bytes} />
        : <progress aria-label={phases[progress?.phase ?? 'check']} />}
    </div>}
    {issue}
    {success && <div className="success-panel" role="status">
      <strong>{l('Clé écrite et relue', 'USB write and read-back verified')} · {success.model}</strong>
      <p>{quantity(bytes, language)} · SHA-256</p><code className="path">{sha256}</code>
      <p>{l('Éjectez la clé depuis le bureau. Testez le démarrage UEFI sur le PC avant toute installation.',
        'Eject from your desktop. Test UEFI boot on the PC before installing.')}</p>
    </div>}
  </section>;
}
