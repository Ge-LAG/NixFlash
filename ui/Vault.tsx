import { useState } from 'react';
import { type Language, translate } from './i18n';
import { local } from './Workbench';
import {
  absolute, BackupGuide, Confirmation, type LifecycleProps, PathSelector,
  quantity, UsageTable, useLifecycle,
} from './Lifecycle';
import { StoragePanel } from './Storage';
import type { NixFlashService } from './services/types';
import type { ProjectRef } from './services/desktop';

interface Snapshot {
  id: string; project: string; profile: string; revision: string; lock_sha256: string;
  created: number; bytes: number; paths: number; exclusive_bytes: number; shared_bytes: number;
  compressed_bytes?: number; shared_paths?: number; next_growth_bytes?: number | null;
  added_bytes: number | null; source_bytes: number | null;
}
interface Totals {
  logical_bytes: number; unique_paths: number; unique_bytes: number; shared_bytes: number; saved_bytes: number;
  shared_paths?: number; unique_objects?: number; unique_object_bytes?: number;
  unique_compressed_bytes?: number; compressed_saved_bytes?: number; compression_delta_bytes?: number | null;
}
interface Repository {
  repository_id: string;
  format: number;
  key_path: string;
  snapshots: Snapshot[];
  stats: Totals & {
    physical_bytes: number; transfer_bytes: number | null; free_bytes?: number; interrupted?: number;
  };
  projects?: Record<string, Totals>;
  verified?: string;
  created?: string;
  restored?: string;
  saved?: string;
  key_restored?: boolean;
}
interface System {
  id: string; profile: string; revision: string; lock_sha256: string;
  present: boolean; protected: boolean; bytes: number;
}
type Fields = Record<string, unknown>;
type VaultProps = LifecycleProps & {
  service: NixFlashService; source: ProjectRef | null; repository: string;
};
type Pending = { action: string; fields: Fields; title: string; explanation: string; phrase?: string };
type Submit = (action: string, fields?: Fields) => void;

function TotalsPanel({ totals, caption, language }: { totals: Totals; caption: string; language: Language }) {
  const l = local(language);
  const count = (n?: number) => n?.toLocaleString(language) ?? translate(language, 'unknown');
  const delta = totals.compression_delta_bytes;
  const savings = delta == null || !Number.isSafeInteger(delta) ? translate(language, 'unknown')
    : (delta < 0 ? '−' : delta > 0 ? '+' : '') + quantity(Math.abs(delta), language);
  return <>
    <dl>
      <div><dt>{l('Chemins distincts', 'Distinct paths')}</dt><dd>{count(totals.unique_paths)}</dd></div>
      <div><dt>{l('Chemins communs', 'Shared paths')}</dt><dd>{count(totals.shared_paths)}</dd></div>
      <div><dt>{l('Objets NAR distincts', 'Distinct NAR objects')}</dt><dd>{count(totals.unique_objects)}</dd></div>
      <div><dt>{l('Gain par compression', 'Compression savings')}</dt><dd>{savings}</dd></div>
    </dl>
    <p className="subtle">{l('NAR distincts comparés un à un, taille initiale moins taille compressée. Un gain négatif indique une augmentation.',
      'Distinct NARs compared one to one, original size minus compressed size. A negative value means compression increased the size.')}</p>
    <UsageTable language={language} caption={caption} rows={[
      [l('Volume logique avant partage', 'Logical size before sharing'), totals.logical_bytes],
      [l('Volume logique dédupliqué par chemin', 'Logical size deduplicated by path'), totals.unique_bytes],
      [l('Objets NAR uniques', 'Unique NAR objects'), totals.unique_object_bytes],
      [l('Part commune comptée une fois', 'Shared data counted once'), totals.shared_bytes],
      [l('Répétitions évitées', 'Repeated content avoided'), totals.saved_bytes],
      [l('Objets NAR compressés uniques', 'Unique compressed NAR objects'), totals.unique_compressed_bytes],
      [l('Répétitions évitées après compression', 'Avoided duplicate compressed content'), totals.compressed_saved_bytes],
    ]} />
  </>;
}

function Stats({ repository, language }: { repository: Repository; language: Language }) {
  const { stats, snapshots } = repository;
  const l = local(language);
  const date = (seconds: number) => new Date(seconds * 1000).toLocaleString(language);
  const series = [...snapshots].sort((a, b) => a.created - b.created);
  const name = (item: Snapshot) => date(item.created) + ' · ' + item.profile + ' · ' + item.id.slice(0, 10);
  return <details className="nf-card">
    <summary>{l('Déduplication et volumes', 'Deduplication and volumes')}</summary>
    <TotalsPanel totals={stats} language={language} caption={l('Dépôt de composants', 'Component repository')} />
    <UsageTable language={language} caption={l('Fichiers et transfert', 'Files and transfer')} rows={[
      [l('Longueur cumulée des fichiers', 'Sum of file lengths'), stats.physical_bytes],
      [l('Espace libre du volume', 'Volume free space'), stats.free_bytes],
      [l('Transfert', 'Transfer'), stats.transfer_bytes],
    ]} />
    <p>{l('Les tailles NAR compressées précèdent le chiffrement et excluent les métadonnées. Les longueurs des fichiers chiffrés ne mesurent pas les blocs physiques alloués ou récupérables, notamment avec Btrfs.',
      'Compressed NAR sizes precede encryption and exclude metadata. Encrypted file lengths do not measure allocated or recoverable physical blocks, especially on Btrfs.')}</p>
    {Object.entries(repository.projects ?? {}).map(([id, totals]) => {
      const group = series.filter(item => item.project === id);
      return <details key={id} className="nf-card">
        <summary>{l('Projet', 'Project')} · {id.slice(0, 12)} · {group.length} {l('instantanés', 'snapshots')}</summary>
        <code className="path">{id}</code>
        {!!group.length && <p>{l('Période d’archivage', 'Archive period')} · {date(group[0].created)} → {date(group[group.length - 1].created)}</p>}
        <TotalsPanel totals={totals} language={language} caption={l('Volumes du projet', 'Project volumes')} />
        <p>{l('Plusieurs projets peuvent partager les mêmes composants. Ne cumulez pas ces totaux.',
          'Projects can share components. Do not add these totals together.')}</p>
      </details>;
    })}
    {!!series.length && <>
      <UsageTable language={language} caption={l('Évolution des volumes logiques', 'Logical size over time')}
        rows={series.map(item => [name(item), item.bytes])} />
      <UsageTable language={language} caption={l('Croissance observée des fichiers chiffrés', 'Observed growth of encrypted files')}
        rows={series.map(item => [name(item), item.added_bytes])} />
    </>}
  </details>;
}

function Capture({ source, service, submit, ask, ...props }: VaultProps & {
  submit: Submit; ask(pending?: Pending): void;
}) {
  const { language, run } = props;
  const l = local(language);
  const [systems, setSystems] = useState<System[]>();
  const [id, setId] = useState('');
  const [file, setFile] = useState('');
  const [include, setInclude] = useState(false);
  if (!source || !service.cacheAction) return <p className="note">
    {l('Pour ajouter une version ou importer une archive de composants, ouvrez le projet et approuvez sa révision. La consultation et la récupération restent disponibles sans clone.',
      'To add a version or import a component archive, open the project and approve its revision. Browsing and recovery remain available without a clone.')}
  </p>;
  const project = { project: source.path, revision: source.revision, lock_sha256: source.lock_sha256 };
  const cache = async (action: 'list' | 'verify') => {
    const raw = await service.cacheAction!({
      ...source, action, id: '', profile: '', file: action === 'verify' ? file : '', confirm: '',
    });
    const data = JSON.parse(raw);
    if (!data || data.error) throw new Error('vault_invalid');
    return data;
  };
  const load = () => run(async () => {
    ask();
    setSystems(undefined);
    setId('');
    const data = await cache('list');
    if (!Array.isArray(data.entries)) throw new Error('vault_invalid');
    setSystems(data.entries.filter((item: System) => item.present && item.protected));
  });
  const inspect = () => run(async () => {
    ask();
    const data = await cache('verify');
    if (!/^[a-f0-9]{64}$/.test(data.fingerprint) || !data.verified) throw new Error('vault_invalid');
    ask({
      action: 'import', fields: { ...project, file, confirm: data.fingerprint },
      title: l('Importer cette archive', 'Import this archive'),
      explanation: [file, data.verified.profile, data.verified.revision, 'SHA-256', data.fingerprint].join(' · '),
    });
  });
  const selected = systems?.find(item => item.id === id);
  return <details className="nf-card">
    <summary>{l('Ajouter des composants au dépôt', 'Add components to the repository')}</summary>
    <code className="path">{source.path}</code>
    <button className="secondary" onClick={load}>{l('Lister les systèmes protégés', 'List protected systems')}</button>
    {systems && !systems.length && <p>{l('Protégez d’abord un système disponible dans les caches du projet.',
      'Protect an available system in project caches first.')}</p>}
    {!!systems?.length && <>
      <label className="field">{l('Système protégé', 'Protected system')}
        <select value={id} onChange={event => { setId(event.target.value); setInclude(false); ask(); }}>
          <option value="">—</option>
          {systems.map(item => <option value={item.id} key={item.id}>
            {item.profile} · {item.revision.slice(0, 12)} · {quantity(item.bytes, language)}
          </option>)}
        </select>
      </label>
      {selected && <>
        <code className="path">Git · {selected.revision}</code>
        <code className="path">flake.lock · {selected.lock_sha256}</code>
        <label className="consent"><input type="checkbox" checked={include}
          onChange={event => { setInclude(event.target.checked); ask(); }} />
          {l('Inclure les fichiers suivis de cette révision. J’ai vérifié qu’ils ne contiennent aucun secret.',
            'Include tracked files for this revision. I checked them for secrets.')}
        </label>
        <button className="primary" onClick={() => submit('save', { ...project, id, include_sources: include })}>
          {l('Enregistrer un instantané', 'Save snapshot')}
        </button>
      </>}
    </>}
    <PathSelector {...props} kind="file" value={file} onChange={value => { setFile(value); ask(); }}
      label={l('Archive autonome .nfc', 'Standalone .nfc archive')} />
    <button className="secondary" disabled={!absolute(file) || !file.endsWith('.nfc')} onClick={inspect}>
      {l('Vérifier avant import', 'Verify before import')}
    </button>
  </details>;
}

function SnapshotPanel({ snapshot, submit, verified, ask, signature, project, clearSignature, ...props }: LifecycleProps & {
  project?: string; clearSignature(): void;
  snapshot: Snapshot; submit: Submit; verified: boolean; signature: boolean; ask(pending?: Pending): void;
}) {
  const { language } = props;
  const l = local(language);
  const [destination, setDestination] = useState('');
  const [attach, setAttach] = useState(false);
  const id = snapshot.id;
  const restore = { snapshot: id, confirm: id, ...(attach && project ? { project } : {}) };
  const catalog = attach && project ? ' · ' + project
    : ' · ' + l('Catalogue indépendant du clone', 'Independent catalog without a clone');
  return <article className="nf-card">
    <h3>{snapshot.profile} · {new Date(snapshot.created * 1000).toLocaleString(language)}</h3>
    <code className="path">Git · {snapshot.revision}</code>
    <code className="path">flake.lock · {snapshot.lock_sha256}</code>
    <code className="path">{l('Identifiant', 'ID')} · {id}</code>
    <p>{snapshot.paths.toLocaleString(language)} {l('composants', 'components')} · {quantity(snapshot.bytes, language)}</p>
    <p><strong>{l('Croissance estimée du prochain instantané', 'Estimated growth for the next snapshot')}</strong>
      {' · '}{quantity(snapshot.next_growth_bytes, language)}</p>
    <p className="subtle">{l('Médiane d’au moins trois ajouts récents pour ce projet et ce profil, hors métadonnées de publication. Le volume réseau reste inconnu.',
      'Median of at least three recent increments for this project and profile, excluding publication metadata. Network transfer remains unknown.')}</p>
    <details>
      <summary>{l('Partage entre versions', 'Sharing between versions')}</summary>
      <p>{l('Chemins communs', 'Shared paths')} · {snapshot.shared_paths?.toLocaleString(language) ?? translate(language, 'unknown')}</p>
      <UsageTable language={language} caption={l('Mesures de la version', 'Version measurements')} rows={[
        [l('Exclusif', 'Exclusive'), snapshot.exclusive_bytes],
        [l('Partagé', 'Shared'), snapshot.shared_bytes],
        [l('NAR compressés', 'Compressed NARs'), snapshot.compressed_bytes],
        [l('Croissance des fichiers chiffrés', 'Encrypted file growth'), snapshot.added_bytes],
        [l('Fichiers sources', 'Source files'), snapshot.source_bytes],
      ]} />
    </details>
    <button className="secondary" onClick={() => submit('verify', { snapshot: id })}>
      {l('Vérifier l’instantané', 'Verify snapshot')}
    </button>
    {verified && <>
      <p className="level-ok" role="status">✓ {l('Instantané vérifié', 'Snapshot verified')}</p>
      {project && <>
        <label className="consent"><input type="checkbox" checked={attach} onChange={event => {
          ask(); clearSignature(); setAttach(event.target.checked);
        }} />
          {l('Rattacher la protection au clone approuvé après contrôle de la révision',
            'Attach protection to the approved clone after checking its revision')}
        </label>
        <code className="path">{project}</code>
      </>}
      <button className="primary" onClick={() => ask({
        action: 'restore', fields: restore,
        title: l('Restaurer les composants', 'Restore components'),
        explanation: l('Le magasin Nix recevra les composants vérifiés. Une protection conservera le système. Aucune image n’est écrite sur un support.',
          'Verified components will be imported into the Nix store. A protection will retain the system. No image is written to media.') + catalog,
        phrase: id.slice(0, 12),
      })}>{l('Restaurer les composants', 'Restore components')}</button>
      {signature && <div className="warning" role="alert">
        <div>
          <p>{l('Le démon Nix a refusé la signature dans cette session. Une autorisation ponctuelle peut permettre l’import de cette seule copie vérifiée. Aucune clé permanente ne sera ajoutée.',
            'The Nix daemon refused the signature in this session. A one-time authorization may allow importing this verified copy only. No permanent key will be added.')}</p>
          <button className="secondary" onClick={() => ask({
            action: 'restore_admin', fields: restore,
            title: l('Autoriser l’import signé', 'Authorize signed import'),
            explanation: l('Après une nouvelle vérification, le système pourra demander une autorisation d’administration pour cet import hors ligne.',
              'Following another verification, the system may ask for administrator permission for this offline import.') + catalog,
            phrase: id.slice(0, 12),
          })}>{l('Préparer l’autorisation ponctuelle', 'Prepare one-time authorization')}</button>
        </div>
      </div>}
      <PathSelector {...props} value={destination} onChange={value => { setDestination(value); ask(); }}
        label={l('Destination de récupération', 'Recovery destination')} />
      <button className="secondary" disabled={!absolute(destination)}
        onClick={() => submit('export', { snapshot: id, destination })}>
        {l('Exporter une archive autonome .nfc', 'Export standalone .nfc archive')}
      </button>
      {snapshot.source_bytes != null && <>
        <p>{l('Les sources récupérées ne contiennent ni historique ni dossier .git.', 'Recovered source files omit history and the .git directory.')}</p>
        <button className="secondary" disabled={!absolute(destination)} onClick={() => ask({
          action: 'sources', fields: { snapshot: id, destination },
          title: l('Extraire les sources', 'Extract sources'),
          explanation: l('Une nouvelle copie en clair sera créée ici', 'A new unencrypted copy will be created here') + ' · ' + destination,
        })}>{l('Extraire les sources', 'Extract sources')}</button>
      </>}
    </>}
  </article>;
}

function Vault({ repository, source, service, ...props }: VaultProps) {
  const { command, language } = props;
  const { perform, issue } = useLifecycle(props);
  const l = local(language);
  const [data, setData] = useState<Repository>();
  const [pending, ask] = useState<Pending>();
  const [selected, setSelected] = useState('');
  const [project, setProject] = useState('');
  const [key, setKey] = useState('');
  const [localAuthority, setLocalAuthority] = useState(false);
  const [signature, setSignature] = useState('');
  const [done, setDone] = useState('');
  const picker = { ...props, run: perform };
  const request = async (action: string, fields: Fields = {}) => {
    const result = await command('lifecycle', { area: 'vault', action, repository, ...fields });
    if (typeof result.repository_id !== 'string' || !/^[0-9a-f]{64}$/.test(result.repository_id)) {
      throw new Error('vault_invalid');
    }
    return result as unknown as Repository;
  };
  const submit: Submit = (action, fields) => perform(async () => {
    ask(undefined);
    setDone('');
    setSignature('');
    let result: Repository;
    try {
      result = await request(action, fields);
    } catch (error) {
      if (action === 'restore' && error === 'vault_signature' && typeof fields?.snapshot === 'string'
          && data?.verified === fields.snapshot) {
        setSignature(fields.snapshot);
        return;
      }
      if (action === 'export' && error === 'lifecycle_failed') throw new Error('vault_external');
      if (action !== 'export' && action !== 'sources') setData(undefined);
      throw error;
    }
    if (!Array.isArray(result.snapshots) || !result.stats) throw new Error('vault_invalid');
    if (action === 'recover_key') setKey('');
    setData(result);
    setDone(action);
    if (result.saved) { setSelected(result.saved); setProject(''); }
  });
  const checkKey = () => perform(async () => {
    ask(undefined);
    setDone('');
    const result = await request('recover_key', { file: key });
    ask({
      action: 'recover_key', fields: { file: key, confirm: result.repository_id },
      title: l('Installer la clé vérifiée', 'Install verified key'),
      explanation: l('Vérifiez cet identifiant de dépôt avant l’installation', 'Check this repository ID before installing') + ' · ' + result.repository_id,
      phrase: result.repository_id.slice(0, 12),
    });
  });
  const projects = [...new Set(data?.snapshots.map(snapshot => snapshot.project) ?? [])];
  const items = data?.snapshots.filter(item => !project || item.project === project) ?? [];
  const snapshot = items.find(item => item.id === selected) ?? items[0];
  return <section>
    <button className="primary" onClick={() => submit('list')}>{l('Ouvrir le dépôt', 'Open repository')}</button>
    <button className="secondary" onClick={() => submit('reindex')}>{l('Vérifier et reconstruire l’index', 'Verify and rebuild index')}</button>
    {!data && <details className="nf-card">
      <summary>{l('Créer un nouveau dépôt', 'Create a new repository')}</summary>
      <p>{l('Choisissez un dossier vide dédié. Gardez une copie séparée de la clé de secours.',
        'Choose an empty dedicated folder. Keep a separate backup of the recovery key.')}</p>
      <label className="consent">
        <input type="checkbox" checked={localAuthority} onChange={event => { setLocalAuthority(event.target.checked); ask(undefined); }} />
        {l('Dépôt local de référence, hors synchronisation, écrit par ce seul ordinateur. Autoriser les simulations de purge.',
          'Primary local repository, outside synchronization and written only by this computer. Allow purge previews.')}
      </label>
      <p>{l('Laissez cette option décochée sur un dossier synchronisé ou partagé. Aucun nettoyage automatique.',
        'Leave this off on a shared or synchronized folder. No automatic cleanup.')}</p>
      <button className="secondary" onClick={() => ask({
        action: 'init', fields: { local_authority: localAuthority }, title: l('Initialiser le dépôt', 'Initialize repository'),
        explanation: repository + ' · ' + (localAuthority ? l('Référence locale', 'Local authority') : l('Purge interdite', 'Purge disabled')),
      })}>{l('Préparer la création', 'Prepare creation')}</button>
    </details>}
    {!data && <details className="nf-card">
      <summary>{l('Récupérer une clé après réinstallation', 'Recover a key after reinstalling')}</summary>
      <PathSelector {...picker} kind="file" value={key} onChange={value => { setKey(value); ask(undefined); }}
        label={l('Copie privée de la clé', 'Private key backup')} />
      <button className="secondary" disabled={!absolute(key)} onClick={checkKey}>
        {l('Vérifier la clé de secours', 'Check recovery key')}
      </button>
    </details>}
    {issue}
    {data && <>
      <div className="nf-card">
        <h3>{l('Dépôt de sauvegarde', 'Backup repository')} · {data.snapshots.length} {l('instantanés', 'snapshots')}</h3>
        <code className="path">{data.repository_id}</code>
        {!!data.stats.interrupted && <p role="alert" className="warning">{l('Instantanés interrompus à examiner', 'Interrupted snapshots to review')} · {data.stats.interrupted}</p>}
        <p>{l('Sauvegardez cette clé privée séparément du dépôt. Sans elle, les composants chiffrés peuvent être perdus.',
          'Back up this private key separately from the repository. Without it, encrypted components may be lost.')}</p>
        <code className="path">{data.key_path}</code>
        {done && done !== 'list' && done !== 'verify' && <p role="status" className="level-ok">
          ✓ {l('Action terminée', 'Action completed')} {data.created && <code className="path">{data.created}</code>}
        </p>}
      </div>
      {projects.length > 1 && <label className="field">{l('Projets sauvegardés', 'Backed-up projects')}
        <select value={project} onChange={event => { setProject(event.target.value); setSelected(''); ask(undefined); }}>
          <option value="">{l('Tous les projets', 'All projects')}</option>
          {projects.map(id => <option key={id} value={id}>{id}</option>)}
        </select>
      </label>}
      {snapshot && <>
        <label className="field">{l('Version sauvegardée', 'Saved version')}
          <select value={snapshot.id} onChange={event => { setSelected(event.target.value); ask(undefined); }}>
            {items.map(item => <option key={item.id} value={item.id}>
              {item.profile} · {item.revision.slice(0, 12)} · {new Date(item.created * 1000).toLocaleString(language)} · {item.id.slice(0, 10)}
            </option>)}
          </select>
        </label>
        <SnapshotPanel key={snapshot.id} {...picker} snapshot={snapshot}
          project={source?.path} clearSignature={() => setSignature('')}
          verified={data.verified === snapshot.id} signature={signature === snapshot.id} ask={ask} submit={submit} />
      </>}
      <Stats repository={data} language={language} />
      <Capture {...picker} source={source} service={service} repository={repository} submit={submit} ask={ask} />
    </>}
    {pending && <Confirmation key={pending.action} language={language} title={pending.title}
      explanation={pending.explanation} phrase={pending.phrase} dismiss={() => ask(undefined)}
      confirm={() => submit(pending.action, pending.fields)} />}
  </section>;
}

export function Backups({ source, service, ...props }: Omit<VaultProps, 'repository'>) {
  const { language } = props;
  const l = local(language);
  const [repository, setRepository] = useState('');
  const [storage, setStorage] = useState(false);
  return <section className="section life">
    <h2>{l('Sauvegardes', 'Backups')}</h2>
    <p>{l('Ouvrez un dépôt chiffré sans clone, y compris après une réinstallation. Pour une copie exacte de l’image, choisissez Images.',
      'Open an encrypted repository without a clone, including after reinstalling. For an exact image copy, choose Images.')}</p>
    <BackupGuide language={language} />
    <PathSelector {...props} value={repository} onChange={setRepository} label={l('Dossier du dépôt de sauvegarde', 'Backup repository folder')} />
    <div className="life-switch">
      <button className="secondary" aria-pressed={!storage} onClick={() => setStorage(false)}>{l('Instantanés', 'Snapshots')}</button>
      <button className="secondary" aria-pressed={storage} onClick={() => setStorage(true)}>
        {l('Destinations et entretien', 'Destinations and maintenance')}
      </button>
    </div>
    {storage ? <StoragePanel key={repository} {...props} repository={repository} />
      : absolute(repository) ? <Vault key={JSON.stringify([repository, source?.path, source?.revision, source?.lock_sha256])} {...props} repository={repository} service={service} source={source} />
      : <p className="subtle">{l('Sélectionnez un dossier pour créer, ouvrir ou récupérer un dépôt.', 'Choose a folder to create, open or recover a repository.')}</p>}
  </section>;
}
