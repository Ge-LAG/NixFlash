import { useState } from 'react';
import { local, size } from './Workbench';
import type { Language } from './i18n';
import type { DesktopCommand } from './services/desktop';

interface Props {
  language: Language;
  repository: string;
  busy: boolean;
  command: DesktopCommand;
  run: (operation: () => Promise<void>) => Promise<void>;
}
interface Preview {
  snapshot: string;
  objects: { path: string; nar_bytes: number; compressed: number }[];
  remaining: number;
  project?: string;
  profile?: string;
  revision?: string;
  lock_sha256?: string;
  source_bytes?: number;
  source_files?: number;
  last_source_copy?: boolean;
  nar_bytes: number;
  compressed: number;
  proof: string;
}
interface Mirror {
  id: string;
  path: string;
  state: string;
  verified_at: number | null;
}
interface Status {
  repository_id: string;
  authority: boolean;
  can_finish?: boolean;
  snapshots: string[];
  replicas: Mirror[];
  estimate?: { destination: string; snapshots: number; payloads: number; encoded_bytes: number } | null;
  plan: Preview | null;
  pending: string | null;
  preparing?: string[];
  journal?: { action: string; at: number; item: string | null }[];
  queue: Record<string, number>;
}

export function StoragePanel(props: Props) {
  return props.repository ? <Destinations key={props.repository} {...props} /> : null;
}

function Destinations({ language, repository, busy, command, run }: Props) {
  const l = local(language);
  const [data, setData] = useState<Status>();
  const [selected, setSelected] = useState('');
  const [failure, setFailure] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [finish, setFinish] = useState('');
  const [detach, setDetach] = useState('');
  const plan = data?.plan;
  const target = plan?.snapshot ?? data?.pending;
  const due = target && data?.queue[target];
  const date = (seconds: number) => new Date(seconds * 1000).toLocaleString(language);
  const exact = (bytes: number) => size(bytes, language) + ' (' + bytes.toLocaleString(language) + ' B)';
  const phases: Record<string, string> = {
    pending: l('Transfert en attente', 'Transfer pending'),
    review: l('Vérification antérieure, contrôler le support actuel', 'Previously verified, check the current device'),
    copied: l('Copie terminée, à contrôler', 'Copied, verification pending'),
    verified_local: l('Copie relue dans ce dossier', 'Copy read back in this folder'),
    conflict: l('Conflit de synchronisation', 'Sync conflict'),
    unavailable: l('Destination indisponible', 'Destination unavailable'),
    incomplete: l('Copie incomplète ou à contrôler', 'Incomplete or unverified copy'),
  };
  const error = (reason: unknown) => {
    switch (String(reason)) {
      case 'storage_grace': return l('Le délai de sept jours court encore.', 'The seven-day grace period is still active.');
      case 'storage_unavailable': return phases.unavailable;
      case 'storage_conflict': return phases.conflict + l('. Vérifiez le dossier et les autres copies.', '. Check the folder and other copies.');
      case 'vault_key': return l('Clé absente ou incorrecte.', 'Missing or incorrect key.');
      case 'no_space':
      case 'vault_space': return l('Espace insuffisant pour la copie ou sa vérification.', 'Insufficient space to copy or verify.');
      case 'storage_pending': return l('Contrôlez d’abord le nettoyage interrompu.', 'Review interrupted cleanup first.');
      default: return l('Opération interrompue. Actualisez le suivi et contrôlez les instantanés, la clé et la synchronisation.',
        'Operation interrupted. Refresh status and check the snapshots, key and sync.');
    }
  };
  const send = (action: string, extra: Record<string, unknown> = {}) => run(async () => {
    setFailure('');
    setConfirmation('');
    setDetach('');
    setFinish('');
    try {
      if (action === 'add') {
        const folder = await command('picker', { kind: 'folder', title: l('Dossier de sauvegarde', 'Backup folder') });
        if (!folder) return;
        extra = { folder };
      }
      const result = await command('lifecycle', { area: 'storage', repository, action, ...extra }) as unknown as Status;
      if (!Array.isArray(result.replicas) || !Array.isArray(result.snapshots)) throw new Error();
      setData(result);
      if (!result.snapshots.includes(selected)) setSelected('');
    } catch (reason) {
      setData(undefined);
      setFailure(error(reason));
    }
  });
  return <section className="nf-card">
    <h3>{l('Copies externes et nettoyage du dépôt', 'External copies and repository cleanup')}</h3>
    <p>{l('Chaque copie contient les instantanés chiffrés. Sauvegardez la clé séparément. La relecture du dossier ne confirme pas le transfert vers le cloud.',
      'Each copy contains encrypted snapshots. Back up the key separately. Reading the folder does not confirm cloud delivery.')}</p>
    <fieldset disabled={busy} style={{ border: 0, padding: 0, minWidth: 0 }}>
      <div className="build-row">
        <button className="secondary" onClick={() => send('list')}>{l('Actualiser les destinations', 'Refresh destinations')}</button>
        {data && !data.pending && <button className="secondary" onClick={() => send('add')}>
          {l('Ajouter une destination', 'Add destination')}
        </button>}
      </div>
      {failure && <p role="alert" className="error-banner">{failure}</p>}
      {data && <>
        {!data.replicas.length && <p>{l('Choisissez un répertoire local, externe, réseau ou synchronisé. Un sous-dossier dédié sera créé.',
          'Choose a local, external, network or synced folder. A dedicated subfolder will be created.')}</p>}
        {data.replicas.map(d => <article key={d.id} className="nf-card">
          <code className="path">{d.path}</code>
          <p role="status">{phases[d.state]}{d.verified_at && ' · ' + l('Dernière relecture', 'Last read-back') + ' ' + date(d.verified_at)}</p>
          {data.estimate?.destination === d.id && <p role="status">
            {data.estimate.snapshots} {l('instantanés à copier', 'snapshots to copy')} · {data.estimate.payloads} NAR · {exact(data.estimate.encoded_bytes)}
            <br />{l('Charge NAR compressée absente. La copie réelle dépend aussi des blocs partagés, des sources et des métadonnées.',
              'Missing compressed NAR payloads. Actual transfer also depends on shared blocks, sources and metadata.')}
          </p>}
          <div className="build-row">
            <button className="secondary" onClick={() => send('estimate', { destination: d.id })}>{l('Estimer la copie', 'Estimate copy')}</button>
            <button className="primary" onClick={() => send('copy', { destination: d.id })}>{l('Copier ou reprendre', 'Copy or resume')}</button>
            <button className="secondary" onClick={() => send('verify', { destination: d.id })}>{l('Relire cette copie', 'Verify this copy')}</button>
            <button className="text-button" onClick={() => setDetach(d.id)}>{l('Dissocier', 'Unlink')}</button>
            {detach === d.id && <button className="secondary" onClick={() => send('detach', { destination: d.id, confirm: d.id })}>
              {l('Oublier la destination et conserver les fichiers', 'Forget destination and keep the files')}
            </button>}
          </div>
        </article>)}
        {data.journal?.length ? <details>
          <summary>{l('Historique technique local', 'Local technical history')}</summary>
          <ol>{data.journal.map((event, i) => <li key={i}>{date(event.at)} · <code>{event.action} {event.item?.slice(0, 16)}</code></li>)}</ol>
        </details> : null}
        {data.preparing?.map(id => <article key={id} role="alert">
          <h4>{l('Sauvegarde interrompue', 'Interrupted backup')}</h4>
          <code className="path">{id}</code>
          <p>{l('Copie et nettoyage bloqués. Un contrôle complet précède la publication. En cas d’échec, conservez le dépôt intact.',
            'Copy and cleanup blocked. Publication requires a full check. If it fails, keep the repository intact.')}</p>
          {(data.can_finish ?? data.authority) && !data.pending && data.preparing?.length === 1 && <>
            <label className="field">{l('Saisissez les douze premiers caractères pour publier', 'Enter the first twelve characters to publish')}
              <input value={finish} maxLength={12} autoComplete="off" onChange={event => setFinish(event.target.value)} />
            </label>
            <button className="secondary" disabled={finish !== id.slice(0, 12)}
              onClick={() => send('finish_backup', { snapshot: id, confirm: id })}>
              {l('Vérifier et terminer la sauvegarde', 'Verify and finish backup')}
            </button>
          </>}
        </article>)}
        <h4>{l('Nettoyage sélectif des instantanés', 'Selective snapshot cleanup')}</h4>
        {!data.authority ? <p>{l('Purge bloquée. Seul l’ordinateur qui a créé un dépôt de référence local peut le nettoyer.',
          'Pruning is blocked. Only the creator of a local authoritative repository can clean it up.')}</p> : <>
          <p>{l('Le contrôle relit toutes les données et peut être long. Le délai de grâce conserve les instantanés restaurables. Aucune suppression ne se déclenche à son expiration.',
            'Checks read all data and may take time. Snapshots remain restorable during the grace period. Expiry never triggers deletion.')}</p>
          <p>{l('La purge Restic examine tout le dépôt et peut aussi retirer des blocs orphelins issus de sauvegardes interrompues.',
            'Restic scans the whole repository and may also prune orphaned blocks from interrupted backups.')}</p>
          {data.pending ? <p role="alert">{l('Nettoyage interrompu. La reprise vérifie les versions conservées et peut terminer la purge des objets de la version retirée.', 'Interrupted cleanup. Resume checks every retained version and may finish pruning objects of the removed snapshot.')}</p> :
          <div className="build-row">
            <label className="field">{l('Identifiant de l’instantané', 'Snapshot ID')}
              <select value={selected} onChange={event => {
                setSelected(event.target.value); setData({ ...data, plan: null }); setConfirmation('');
              }}>
                <option value="">{l('Choisir…', 'Select…')}</option>
                {data.snapshots.map(id => <option value={id} key={id}>{id.slice(0, 16)} {data.queue[id] ? ' · ' + date(data.queue[id]) : ''}</option>)}
              </select>
            </label>
            <button disabled={!selected} className="secondary" onClick={() => send('plan', { snapshot: selected })}>{l('Simuler le retrait', 'Preview removal')}</button>
            {selected && data.queue[selected] && <button className="secondary" onClick={() => send('undo', { snapshot: selected })}>
              {l('Annuler la mise en quarantaine', 'Undo quarantine')}
            </button>}
          </div>}
          {plan && <div role="status">
            {plan.revision && <p className="path">{plan.profile} · Git {plan.revision}<br />{l('Projet', 'Project')} · {plan.project}<br />flake.lock · {plan.lock_sha256}</p>}
            {plan.source_files ? <p>{plan.source_files} {l('fichiers sources', 'source files')} · {exact(plan.source_bytes ?? 0)}</p> : null}
            {plan.last_source_copy && <p role="alert" className="error-banner">
              {l('Dernière copie connue de ces sources pour cette révision dans le dépôt. Exportez-les avant de poursuivre.',
                'Last known copy of these sources for this revision in this repository. Export them before continuing.')}
            </p>}
            <p>{l('Instantanés restants', 'Remaining snapshots')} · {plan.remaining}</p>
            {!plan.remaining && <p className="error-banner">{l('Dernière version du dépôt. Sa suppression empêchera toute récupération depuis ce dépôt.',
              'Last version in this repository. Deleting it would prevent recovery from here.')}</p>}
            <details>
              <summary>{plan.objects.length} {l('chemins NAR sans autre référence', 'NAR paths with no other references')}</summary>
              <table><thead><tr><th>{l('Chemin', 'Path')}</th><th>NAR</th><th>{l('Compressé', 'Compressed')}</th></tr></thead>
                <tbody>{plan.objects.map(row => <tr key={row.path}>
                  <th scope="row"><code className="path">{row.path}</code></th><td>{exact(row.nar_bytes)}</td><td>{exact(row.compressed)}</td>
                </tr>)}</tbody>
              </table>
            </details>
            <p>NAR · {exact(plan.nar_bytes)} · {l('Compressé', 'Compressed')} · {exact(plan.compressed)}</p>
            <p>{l('Espace physique récupérable inconnu. Restic et le système de fichiers peuvent partager les blocs.',
              'Reclaimable physical space is unknown. Restic and the filesystem may share blocks.')}</p>
            {due && <p>{l('Purge manuelle possible à partir du', 'Manual removal available after')} {date(due)}</p>}
          </div>}
          {target && <div className="confirmation-panel">
            <code className="path">{target}</code>
            <label className="field">{l('Saisissez les douze premiers caractères pour confirmer', 'Enter the first twelve characters to confirm')}
              <input value={confirmation} maxLength={12} autoComplete="off" onChange={event => setConfirmation(event.target.value)} />
            </label>
            <button className="secondary" disabled={confirmation !== target.slice(0, 12) || Boolean(due && Date.now() < due * 1000)}
              onClick={() => send(data.pending ? 'resume' : due ? 'purge' : 'queue', { snapshot: target, proof: plan?.proof, confirm: target })}>
              {data.pending ? l('Contrôler et reprendre', 'Check and resume') : due ? l('Supprimer définitivement et purger', 'Permanently remove and prune')
                : l('Mettre en quarantaine sept jours', 'Quarantine for seven days')}
            </button>
          </div>}
        </>}
      </>}
    </fieldset>
  </section>;
}
