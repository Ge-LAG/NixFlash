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
  added_bytes: number | null; source_bytes: number | null;
}
interface Repository {
  repository_id: string;
  format: number;
  key_path: string;
  snapshots: Snapshot[];
  stats: {
    logical_bytes: number; unique_paths: number; unique_bytes: number; shared_bytes: number;
    physical_bytes: number; saved_bytes: number; transfer_bytes: number | null;
  };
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

function Stats({ repository, language }: { repository: Repository; language: Language }) {
  const { stats, snapshots } = repository;
  const l = local(language);
  return <details className="nf-card">
    <summary>{l('Déduplication et volumes', 'Deduplication and volumes')}</summary>
    <p>{stats.unique_paths.toLocaleString(language)} {l('chemins distincts', 'distinct paths')}</p>
    <UsageTable language={language} caption={l('Dépôt de composants', 'Component repository')} rows={[
      [l('Volume logique avant partage', 'Logical size before sharing'), stats.logical_bytes],
      [l('Volume logique dédupliqué', 'Deduplicated logical size'), stats.unique_bytes],
      [l('Part commune comptée une fois', 'Shared data counted once'), stats.shared_bytes],
      [l('Répétitions évitées', 'Repeated content avoided'), stats.saved_bytes],
      [l('Volume physique observé', 'Observed physical size'), stats.physical_bytes],
      [l('Transfert', 'Transfer'), stats.transfer_bytes],
    ]} />
    <p>{l('Les tailles NAR décrivent les composants Nix. Le chiffrement, la compression et Btrfs peuvent modifier l’espace réellement occupé.',
      'NAR sizes describe Nix components. Encryption, compression and Btrfs can change the physical space used.')}</p>
    {!!snapshots.length && <UsageTable language={language} caption={l('Évolution des volumes logiques', 'Logical size over time')}
      rows={[...snapshots].sort((a, b) => a.created - b.created).map(item =>
        [new Date(item.created * 1000).toLocaleString(language) + ' · ' + item.profile + ' · ' + item.id.slice(0, 10), item.bytes])} />}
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
      action: 'import', fields: { ...source, file, confirm: data.fingerprint },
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
        <button className="primary" onClick={() => submit('save', { ...source, id, include_sources: include })}>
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

function SnapshotPanel({ snapshot, submit, verified, ask, ...props }: LifecycleProps & {
  snapshot: Snapshot; submit: Submit; verified: boolean; ask(pending?: Pending): void;
}) {
  const { language } = props;
  const l = local(language);
  const [destination, setDestination] = useState('');
  const id = snapshot.id;
  return <article className="nf-card">
    <h3>{snapshot.profile} · {new Date(snapshot.created * 1000).toLocaleString(language)}</h3>
    <code className="path">Git · {snapshot.revision}</code>
    <code className="path">flake.lock · {snapshot.lock_sha256}</code>
    <code className="path">{l('Identifiant', 'ID')} · {id}</code>
    <p>{snapshot.paths.toLocaleString(language)} {l('composants', 'components')} · {quantity(snapshot.bytes, language)}</p>
    <details>
      <summary>{l('Partage entre versions', 'Sharing between versions')}</summary>
      <UsageTable language={language} caption={l('Tailles logiques', 'Logical sizes')} rows={[
        [l('Exclusif', 'Exclusive'), snapshot.exclusive_bytes],
        [l('Partagé', 'Shared'), snapshot.shared_bytes],
        [l('Ajouts', 'Added'), snapshot.added_bytes],
        [l('Fichiers sources', 'Source files'), snapshot.source_bytes],
      ]} />
    </details>
    <button className="secondary" onClick={() => submit('verify', { snapshot: id })}>
      {l('Vérifier l’instantané', 'Verify snapshot')}
    </button>
    {verified && <>
      <p className="level-ok" role="status">✓ {l('Instantané vérifié', 'Snapshot verified')}</p>
      <button className="primary" onClick={() => ask({
        action: 'restore', fields: { snapshot: id, confirm: id },
        title: l('Restaurer les composants', 'Restore components'),
        explanation: l('Le magasin Nix recevra les composants vérifiés. Une protection conservera le système. Aucune image n’est écrite sur un support.',
          'Verified components will be imported into the Nix store. A protection will retain the system. No image is written to media.'),
        phrase: id.slice(0, 12),
      })}>{l('Restaurer les composants', 'Restore components')}</button>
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
    setData(undefined);
    const result = await request(action, fields);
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
          verified={data.verified === snapshot.id} ask={ask} submit={submit} />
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
      : absolute(repository) ? <Vault key={repository} {...props} repository={repository} service={service} source={source} />
      : <p className="subtle">{l('Sélectionnez un dossier pour créer, ouvrir ou récupérer un dépôt.', 'Choose a folder to create, open or recover a repository.')}</p>}
  </section>;
}
