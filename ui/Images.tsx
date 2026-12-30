import { useState } from 'react';
import { type Language, translate } from './i18n';
import { local } from './Workbench';
import {
  absolute, BackupGuide, Confirmation, type LifecycleProps, PathSelector, quantity,
  UsageTable, useLifecycle,
} from './Lifecycle';

type RuleName = 'raw' | 'compressed' | 'cache' | 'archive' | 'snapshot';
type Mode = 'all' | 'latest' | 'days' | 'weekly' | 'monthly' | 'yearly';
type Policy = Record<RuleName, { mode: Mode; count: number }> & { alert_bytes: number };
type Operation = 'transfer' | 'release_export' | 'remove_raw' | 'remove_compressed' | 'remove_folder';
interface Plan {
  operation: Operation; id: string; token: string; confirm: string; paths: string[]; bytes: number;
}
interface Entry {
  id: string; label: string; profile: string; revision: string; lock_sha256: string;
  date: number; size_bytes: number; sha256: string;
  actual_bytes?: number;
  verification: 'valid' | 'invalid' | 'unknown'; verified: number | null;
  image: string; manifest: string; present: boolean;
  compressed: string | null; compressed_present: boolean; compressed_bytes: number;
  backups: { file: string; present: boolean; bytes: number }[];
  favorite: boolean; fallback: boolean; hardware: boolean; source: boolean; snapshot: { id: string; verified_at: number } | null;
  archives: string[]; protection: { export: boolean; central: boolean; external: number | null; unknown: boolean };
  recovery: ('restore' | 'decompress' | 'locate' | 'rebuild')[];
}
interface Catalog {
  images: Entry[];
  policy: Policy;
  global_policy: Policy;
  metrics: {
    raw_bytes: number; compressed_bytes: number; archive_bytes: number;
    shared_bytes: number; exclusive_bytes: number; free_bytes: number; alert: boolean;
    missing: number; orphan_archives: number; duplicates: number; incomplete: number; temporary: number;
  };
  discovered: { file: string; profile: string; revision: string }[];
  recommendations: { id: string; kind: string; bytes: number; action: string }[];
  result?: string;
}
type Fields = Record<string, unknown>;
type Submit = (action: string, fields?: Fields) => void;

function Retention({ language, catalog, submit, project }: {
  language: Language; catalog: Catalog; submit: Submit; project: string;
}) {
  const l = local(language);
  const [scope, setScope] = useState(project ? 'project' : 'global');
  const [draft, setDraft] = useState(project ? catalog.policy : catalog.global_policy);
  const kinds: Record<RuleName, string> = {
    raw: l('Images brutes', 'Raw images'), compressed: l('Images compressées', 'Compressed images'),
    cache: l('Composants protégés', 'Protected components'), archive: l('Archives autonomes', 'Standalone archives'),
    snapshot: l('Instantanés', 'Snapshots'),
  };
  const modes: Record<Mode, string> = {
    all: l('Tout conserver', 'Keep all'), latest: l('Conserver les versions récentes', 'Keep latest versions'),
    days: l('Conserver pendant plusieurs jours', 'Keep by age in days'),
    weekly: l('Conserver par semaine', 'Keep per week'), monthly: l('Conserver par mois', 'Keep per month'),
    yearly: l('Conserver par an', 'Keep per year'),
  };
  const labels: Record<Mode, string> = {
    all: '', latest: 'Versions', days: l('Jours', 'Days'), weekly: l('Par semaine', 'Per week'),
    monthly: l('Par mois', 'Per month'), yearly: l('Par an', 'Per year'),
  };
  const groups = Object.keys(kinds) as RuleName[];
  const valid = groups.every(name => Number.isSafeInteger(draft[name].count) && draft[name].count >= 1
    && draft[name].count <= 36500) && Number.isSafeInteger(draft.alert_bytes) && draft.alert_bytes >= 0;
  return <details className="nf-card">
    <summary>{l('Règles de conservation', 'Retention rules')}</summary>
    <p>{l('Ces règles proposent un tri. Elles ne déclenchent aucune suppression ni levée de protection.',
      'Rules suggest what to review. They never delete files or release protections.')}</p>
    <p>{l('Les périodes calendaires sont calculées en temps universel par profil. Les instantanés reposent sur le dernier inventaire connu. Le retrait se prépare séparément depuis Sauvegardes.',
      'Calendar periods use UTC and are grouped by profile. Snapshot advice uses the last known inventory. Review snapshot removal separately in Backups.')}</p>
    <label className="field">{l('Portée', 'Scope')}
      <select value={scope} onChange={event => {
        setScope(event.target.value);
        setDraft(event.target.value === 'global' ? catalog.global_policy : catalog.policy);
      }}>
        <option value="global">{l('Tous les projets', 'All projects')}</option>
        {project && <option value="project">{l('Ce projet uniquement', 'Only this project')}</option>}
      </select>
    </label>
    {groups.map(name => <div className="policy-row" key={name}>
      <label className="field">{kinds[name]}
        <select value={draft[name].mode} onChange={event => setDraft({
          ...draft, [name]: { mode: event.target.value as Mode, count: draft[name].count || 1 },
        })}>
          {Object.entries(modes).map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}
        </select>
      </label>
      {draft[name].mode !== 'all' && <label className="field">{labels[draft[name].mode]}
        <input type="number" min={1} max={36500} step={1} value={draft[name].count || ''}
          onChange={event => setDraft({ ...draft, [name]: { ...draft[name], count: Number(event.target.value) } })} />
      </label>}
    </div>)}
    <label className="field">{l('Seuil d’alerte en octets, 0 pour désactiver', 'Alert threshold in bytes, 0 to disable')}
      <input type="number" min={0} step={1} max={Number.MAX_SAFE_INTEGER} value={draft.alert_bytes}
        onChange={event => setDraft({ ...draft, alert_bytes: Number(event.target.value) })} />
      <small>{quantity(draft.alert_bytes, language)}</small>
    </label>
    <button className="primary" disabled={!valid} onClick={() => submit('policy', { scope, policy: draft })}>
      {l('Enregistrer les règles', 'Save rules')}
    </button>
    {scope === 'project' && <button className="secondary" onClick={() => submit('policy_reset')}>
      {l('Réutiliser les règles globales', 'Reapply global rules')}
    </button>}
  </details>;
}

function Summary({ catalog, language, select }: {
  catalog: Catalog; language: Language; select(id: string): void;
}) {
  const l = local(language);
  const m = catalog.metrics;
  const { recommendations } = catalog;
  return <>
    {m.alert && <p className="warning" role="alert">{l('Le seuil de stockage est atteint.', 'Storage threshold reached.')}</p>}
    <details className="nf-card">
      <summary>{l('Stockage et anomalies', 'Storage and issues')}</summary>
      <UsageTable language={language} caption={l('Volumes recensés', 'Recorded volumes')} rows={[
        [l('Images brutes', 'Raw images'), m.raw_bytes],
        [l('Copies compressées', 'Compressed copies'), m.compressed_bytes],
        [l('Archives', 'Archives'), m.archive_bytes],
        [l('Composants partagés', 'Shared components'), m.shared_bytes],
        [l('Composants exclusifs', 'Exclusive components'), m.exclusive_bytes],
        [l('Espace libre', 'Free space'), m.free_bytes],
      ]} />
      {catalog.images.length > 0 && <UsageTable language={language} caption={l('Taille déclarée par version', 'Declared size per version')}
        rows={[...catalog.images].reverse().map(image =>
          [new Date(image.date * 1000).toLocaleString(language) + ' · ' + image.profile + ' · ' + image.id.slice(0, 10), image.size_bytes])} />}
      <p>{l('Ces mesures peuvent se recouper. Elles ne doivent pas être additionnées et ne garantissent pas un gain physique.',
        'These measurements can overlap. Do not sum them or treat them as physical savings.')}</p>
      <dl>
        <div><dt>{l('Images manquantes', 'Missing images')}</dt><dd>{m.missing}</dd></div>
        <div><dt>{l('Archives orphelines', 'Orphan archives')}</dt><dd>{m.orphan_archives}</dd></div>
        <div><dt>{l('Doublons', 'Duplicates')}</dt><dd>{m.duplicates}</dd></div>
        <div><dt>{l('Fichiers incomplets', 'Incomplete files')}</dt><dd>{m.incomplete}</dd></div>
        <div><dt>{l('Fichiers temporaires', 'Temporary files')}</dt><dd>{m.temporary}</dd></div>
      </dl>
    </details>
    <details className="nf-card">
      <summary>{l('Recommandations à vérifier', 'Recommendations to review')} · {recommendations.length}</summary>
      <p>{l('Les recommandations ne déclenchent aucune suppression. Simulez le retrait de chaque archive et contrôlez sa copie avant de confirmer.',
        'Recommendations never trigger deletion. Preview each archive removal and check its copy before confirming.')}</p>
      <ul className="life-list">{recommendations.map((item, index) => {
        const image = catalog.images.find(entry => entry.id === item.id);
        return <li key={index}>
          <strong>{item.action === 'remove_raw' ? l('Examiner l’image brute', 'Review raw image')
            : item.action === 'remove_compressed' ? l('Examiner la copie compressée', 'Review compressed copy')
            : l('Vérifier la conservation', 'Review retention')}</strong>
          <p>{item.kind} · {quantity(item.action === 'review' && !item.bytes ? null : item.bytes, language)}</p>
          {item.kind === 'snapshot' && <p>{l('Ouvrez Sauvegardes puis Destinations et entretien. Relisez le dépôt et vérifiez les références avant tout retrait.',
            'Open Backups, then Destinations and maintenance. Recheck the repository and references before any removal.')}</p>}
          {image ? <button className="secondary" onClick={() => select(item.id)}>
            {image.profile} · {image.revision.slice(0, 12)}
          </button> : <code>{item.id}</code>}
        </li>;
      })}</ul>
    </details>
  </>;
}

interface ArchivePlan {
  file: string; copy: string; bytes: number; confirm: string; token: string;
}

function ArchiveRemoval({ entry, project, submit, plan, review, ...props }: LifecycleProps & {
  entry: Entry; project: string; submit: Submit; plan?: ArchivePlan; review(plan?: ArchivePlan): void;
}) {
  const { language, run, command } = props;
  const l = local(language);
  const [file, setFile] = useState('');
  const [copy, setCopy] = useState('');
  const ready = absolute(project) && entry.archives.includes(file) && absolute(file) && file.endsWith('.nfc')
    && absolute(copy) && copy.endsWith('.nfc') && !entry.archives.includes(copy);
  const preview = () => run(async () => {
    review();
    if (!ready) return;
    const response = await command('lifecycle', { area: 'images', action: 'archive_preview',
      project, id: entry.id, file, copy });
    const data = response.plan as ArchivePlan;
    if (!data || data.file !== file || data.copy !== copy || !Number.isSafeInteger(data.bytes) || data.bytes <= 0
        || typeof data.token !== 'string' || !data.token || typeof data.confirm !== 'string' || !data.confirm.trim()) {
      throw new Error('image_invalid');
    }
    review(data);
  });
  const retire = () => {
    if (!ready || !plan || plan.file !== file || plan.copy !== copy) return;
    review();
    submit('archive_retire', { id: entry.id, file, copy, token: plan.token, confirm: plan.confirm });
  };
  return <details>
    <summary>{l('Retrait d’une archive locale .nfc', 'Local .nfc archive removal')}</summary>
    <label className="field">{l('Archive locale à retirer', 'Local archive to remove')}
      <select value={file} onChange={event => { review(); setFile(event.target.value); }}>
        <option value="">{l('Choisir une archive', 'Select an archive')}</option>
        {entry.archives.map(path => <option key={path} value={path}>{path}</option>)}
      </select>
    </label>
    <PathSelector {...props} kind="file" value={copy} onChange={path => { review(); setCopy(path); }}
      label={l('Autre copie .nfc existante', 'Existing external .nfc copy')} />
    <button className="secondary" disabled={!ready} onClick={preview}>
      {l('Vérifier la copie et simuler le retrait', 'Verify copy and preview removal')}
    </button>
    {ready && plan && plan.file === file && plan.copy === copy && <>
      <p className="warning" role="alert">{l('Une seule archive locale sera supprimée. La seconde copie identique vient d’être relue. Aucun fournisseur distant n’a été vérifié.',
        'One local archive will be deleted. An identical second copy was just read back. No remote provider was verified.')}</p>
      <p>{l('Archive à supprimer', 'Archive to delete')} · {quantity(plan.bytes, language)}</p>
      <code className="path">{file}</code>
      <p>{l('Copie conservée', 'Retained copy')}</p>
      <code className="path">{copy}</code>
      <Confirmation key={plan.token} language={language} title={l('Retirer cette archive .nfc', 'Remove this .nfc archive')}
        explanation={l('L’image, les composants Nix et leurs protections ainsi que les instantanés resteront intacts.',
          'The image, Nix closure, protections and snapshots will remain intact.')}
        phrase={plan.confirm} confirm={retire} dismiss={() => review()} />
    </>}
  </details>;
}

function ImageDetails({ entry, project, submit, open, archive, review, ...props }: LifecycleProps & {
  archive?: ArchivePlan; review(plan?: ArchivePlan): void;
  entry: Entry; project: string; submit: Submit; open(file: string): void;
}) {
  const { language, run, command } = props;
  const l = local(language);
  const [folder, setFolder] = useState('');
  const [label, setLabel] = useState(entry.label);
  const [favorite, setFavorite] = useState(entry.favorite);
  const [fallback, setFallback] = useState(entry.fallback);
  const [hardware, setHardware] = useState(entry.hardware);
  const [plan, setPlan] = useState<Plan>();
  const { id, protection } = entry;
  const yes = (value: boolean) => value ? l('Oui', 'Yes') : l('Non', 'No');
  const unknown = translate(language, 'unknown');
  const actions: Record<Operation, string> = {
    transfer: l('Créer la protection centrale', 'Create central protection'),
    release_export: l('Retirer le lien de l’export', 'Release the export root'),
    remove_raw: l('Retirer l’image brute', 'Remove raw image'),
    remove_compressed: l('Retirer la copie compressée', 'Remove compressed copy'),
    remove_folder: l('Retirer le dossier d’export', 'Remove export folder'),
  };
  const explanations: Record<Operation, string> = {
    transfer: l('Je fais confiance à la révision Git et au verrou affichés. J’autorise leur évaluation Nix hors ligne pour protéger les composants. Le lien d’origine demeure en place.',
      'I trust the displayed revision and lock. I allow offline Nix evaluation to protect components. The original link remains in place.'),
    release_export: l('Seul le lien de l’export sera retiré après contrôle de la protection centrale. Le nettoyage Nix est une autre opération.',
      'Only the export link will be removed after checking the central protection. Nix garbage collection is separate.'),
    remove_raw: l('La copie brute locale disparaîtra. Contrôlez votre sauvegarde exacte avant de continuer.',
      'The local raw image will be removed. Check your exact backup first.'),
    remove_compressed: l('La copie compressée locale disparaîtra. Vérifiez la disponibilité des autres copies.',
      'The local compressed copy will be removed. Check that the other copies are available.'),
    remove_folder: l('Le dossier et son manifeste local disparaîtront. Le catalogue conserve les métadonnées, sans les octets de l’image.',
      'The folder and local manifest will be removed. The catalog retains metadata without the image bytes.'),
  };
  const recovery = {
    locate: l('Relocaliser un export', 'Locate an export'), restore: l('Restaurer une sauvegarde', 'Restore a backup'),
    decompress: l('Décompresser une copie', 'Decompress a copy'), rebuild: l('Reconstruire depuis le projet', 'Rebuild from the project'),
  };
  const preview = (operation: Operation) => run(async () => {
    setPlan(undefined);
    const response = await command('lifecycle', { area: 'images', action: 'preview', project, id, operation });
    const data = response.plan as Plan;
    if (!data || data.id !== id || data.operation !== operation || typeof data.token !== 'string'
      || !data.token || typeof data.confirm !== 'string' || !data.confirm || !Array.isArray(data.paths)
      || !data.paths.every(path => typeof path === 'string')) throw new Error('image_invalid');
    setPlan(data);
  });
  const apply = () => {
    if (!plan) return;
    setPlan(undefined);
    const { token, operation, confirm } = plan;
    submit('apply', { token, operation, confirm, id, ...(operation === 'transfer'
      ? { accepted: true, revision: entry.revision, lock_sha256: entry.lock_sha256 } : {}) });
  };
  const available: Operation[] = [];
  if (project && protection.export && !protection.central) available.push('transfer');
  if (project && protection.export && protection.central) available.push('release_export');
  if (entry.present) available.push('remove_raw');
  if (entry.compressed_present) available.push('remove_compressed');
  if (!entry.present && !entry.compressed_present && !protection.export) available.push('remove_folder');
  return <article className="nf-card">
    <h3>{entry.label || entry.profile} · {entry.profile}</h3>
    <code className="path">{entry.image}</code>
    <p>{entry.present ? l('Image présente', 'Image present') : l('Image absente', 'Image missing')}
      {' · '}{quantity(entry.size_bytes, language)}</p>
    {entry.present && entry.actual_bytes != null && entry.actual_bytes !== entry.size_bytes &&
      <p className="warning" role="alert">{l('Taille réelle différente', 'Actual size differs')} · {quantity(entry.actual_bytes, language)}</p>}
    <p>{entry.verification === 'valid' ? l('Dernier contrôle réussi', 'Last check passed')
      : entry.verification === 'invalid' ? l('Échec du dernier contrôle', 'Last check failed')
      : l('Non vérifiée', 'Unchecked')}
      {entry.verified && ' · ' + new Date(entry.verified * 1000).toLocaleString(language)}</p>
    <code className="hash path">{entry.sha256}</code>
    <button className="primary" disabled={!entry.present} onClick={() => submit('verify', { id })}>
      {l('Contrôler l’intégrité', 'Check integrity')}
    </button>
    {entry.present && (entry.image.endsWith('.img') || entry.image.endsWith('.iso')) && <button className="secondary" onClick={() => open(entry.image)}>
      {l('Ouvrir pour vérification et préparation', 'Open for verification and preparation')}
    </button>}
    {!entry.present && entry.recovery.length > 0 && <p>{l('Pistes de récupération', 'Recovery options')} · {entry.recovery.map(key => recovery[key]).join(' · ')}</p>}
    <details>
      <summary>{l('Manifestes, sources et sauvegardes', 'Manifests, sources and backups')}</summary>
      <dl>
        <div><dt>{l('Manifeste', 'Manifest')}</dt><dd><code>{entry.manifest}</code></dd></div>
        <div><dt>Git</dt><dd><code>{entry.revision}</code></dd></div>
        <div><dt>flake.lock</dt><dd><code>{entry.lock_sha256}</code></dd></div>
        <div><dt>{l('Sources', 'Sources')}</dt><dd>{yes(entry.source)}</dd></div>
        <div><dt>{l('Copie compressée', 'Compressed copy')}</dt><dd>
          {entry.compressed_present ? quantity(entry.compressed_bytes, language) : l('Absente', 'Missing')}
          <code className="path">{entry.compressed}</code></dd></div>
        <div><dt>{l('Sauvegardes exactes', 'Exact backups')}</dt><dd>{entry.backups.length}
          {entry.backups.map(item => <p key={item.file}>{item.present ? quantity(item.bytes, language) : l('Absente', 'Missing')}
            <code className="path">{item.file}</code></p>)}</dd></div>
        <div><dt>{l('Composants .nfc', '.nfc components')}</dt><dd>{entry.archives.length}
          {entry.archives.map(path => <code key={path} className="path">{path}</code>)}</dd></div>
        <div><dt>{l('Instantané', 'Snapshot')}</dt><dd>{entry.snapshot ? <>
          <code className="path">{entry.snapshot.id}</code>
          {l('Dernière lecture', 'Last read')} · {new Date(entry.snapshot.verified_at * 1000).toLocaleString(language)}
          <p>{l('La présence actuelle doit être contrôlée dans Sauvegardes.', 'Confirm current availability in Backups.')}</p>
        </> : unknown}</dd></div>
      </dl>
    </details>
    <details>
      <summary>{l('Étiquettes et validations', 'Tags and validation')}</summary>
      <label className="field">{l('Libellé', 'Label')}<input maxLength={120} value={label} onChange={event => setLabel(event.target.value)} /></label>
      <label className="consent"><input type="checkbox" checked={favorite} onChange={event => setFavorite(event.target.checked)} />
        {l('Favori', 'Favorite')}</label>
      <label className="consent"><input type="checkbox" checked={fallback} onChange={event => setFallback(event.target.checked)} />
        {l('Image de secours', 'Fallback image')}</label>
      <label className="consent"><input type="checkbox" checked={hardware} onChange={event => setHardware(event.target.checked)} />
        {l('J’ai validé cette image sur le matériel cible.', 'I tested this image on the target hardware.')}</label>
      <button className="secondary" onClick={() => submit('update', { id, label, favorite, fallback, hardware })}>
        {l('Enregistrer les indications', 'Save annotations')}
      </button>
    </details>
    <details>
      <summary>{l('Compression et copies', 'Compression and copies')}</summary>
      {entry.present && !entry.compressed_present && <button className="secondary" onClick={() => submit('compress', { id })}>
        {l('Créer une copie .zst', 'Create a .zst copy')}
      </button>}
      {entry.compressed_present && !entry.present && <button className="secondary" onClick={() => submit('decompress', { id })}>
        {l('Décompresser sur place', 'Decompress in place')}
      </button>}
      <p>{l('La sauvegarde .nfi chiffrée requiert une clé cache.agekey valide. Sauvegardez cette clé séparément. La copie simple n’est pas chiffrée.',
        'An encrypted .nfi backup requires a valid cache.agekey. Back up the key separately. A plain copy is unencrypted.')}</p>
      <PathSelector {...props} label={l('Dossier de copie', 'Copy destination')} value={folder} onChange={setFolder} />
      <button className="secondary" disabled={!absolute(folder) || !entry.present}
        onClick={() => submit('copy', { id, destination: folder })}>{l('Copier l’export', 'Copy export')}</button>
      <button className="primary" disabled={!absolute(folder) || !entry.present}
        onClick={() => submit('backup', { id, destination: folder })}>{l('Sauvegarder en .nfi', 'Back up as .nfi')}</button>
    </details>
    {project && entry.archives.length > 0 && <ArchiveRemoval {...props} entry={entry} project={project}
      submit={submit} plan={archive} review={next => { setPlan(undefined); review(next); }} />}
    <details>
      <summary>{l('Protections et nettoyage manuel', 'Protections and manual cleanup')}</summary>
      <dl>
        <div><dt>{l('Lien de l’export', 'Export root')}</dt><dd>{yes(protection.export)}</dd></div>
        <div><dt>{l('Protection centrale', 'Central root')}</dt><dd>{yes(protection.central)}</dd></div>
        <div><dt>{l('Autres protections', 'Other roots')}</dt><dd>{protection.external ?? unknown}</dd></div>
      </dl>
      {protection.unknown && <p className="warning">{l('L’inventaire des protections est incomplet.', 'Protection inventory is incomplete.')}</p>}
      <p>{l('Prévisualisez chaque action. Une simulation ne retire aucun fichier et ne lance pas de nettoyage Nix.',
        'Preview each action. A preview never removes files or runs Nix garbage collection.')}</p>
      {available.map(operation => <button className="secondary" key={operation} onClick={() => preview(operation)}>
        {l('Simuler', 'Preview')} · {actions[operation]}
      </button>)}
      {plan && <>
        <ul className="life-list">{plan.paths.map(path => <li key={path}><code>{path}</code></li>)}</ul>
        <p>{l('Volume concerné', 'Affected size')} · {quantity(plan.bytes, language)}</p>
        <code className="path">Git · {entry.revision}</code><code className="path">flake.lock · {entry.lock_sha256}</code>
        <Confirmation key={plan.token} language={language} title={actions[plan.operation]}
          explanation={explanations[plan.operation]} phrase={plan.confirm} confirm={apply} dismiss={() => setPlan(undefined)} />
      </>}
    </details>
  </article>;
}

export function ImageCatalog({ source, open, ...props }: LifecycleProps & {
  source?: string; open(file: string): void;
}) {
  const { language, command } = props;
  const { perform: execute, issue } = useLifecycle(props);
  const [archive, review] = useState<ArchivePlan>();
  const perform: LifecycleProps['run'] = operation => {
    review(undefined);
    return execute(operation);
  };
  const l = local(language);
  const [project, setProject] = useState(source ?? '');
  const [projects, setProjects] = useState<string[]>(source ? [source] : []);
  const [catalog, setCatalog] = useState<Catalog>();
  const [selected, setSelected] = useState('');
  const [file, setFile] = useState('');
  const [backup, setBackup] = useState('');
  const [key, setKey] = useState('');
  const [proof, setProof] = useState('');
  const [destination, setDestination] = useState('');
  const [generation, setGeneration] = useState(0);
  const [completed, setCompleted] = useState(false);
  const apply = async (action: string, fields: Fields = {}, scope = project) => {
    setProof('');
    setCompleted(false);
    const data = await command('lifecycle', { area: 'images', action, project: scope, ...fields }).catch(error => {
      if ((action === 'backup' || action === 'copy') && error === 'lifecycle_failed') throw new Error('image_external');
      throw error;
    });
    if (!Array.isArray(data.images) || !data.policy || !data.metrics || !Array.isArray(data.recommendations)) {
      throw new Error('image_invalid');
    }
    const result = data as unknown as Catalog;
    setCatalog(result);
    setGeneration(value => value + 1);
    setSelected(id => result.images.some(item => item.id === id) ? id : result.images[0]?.id ?? '');
    setCompleted(action !== 'list' && action !== 'verify');
    if (action === 'verify' && result.images.find(item => item.id === fields.id)?.verification !== 'valid') {
      throw new Error('image_invalid');
    }
    if (action === 'restore_key') setKey('');
  };
  const submit: Submit = (action, fields) => perform(() => apply(action, fields));
  const refresh = (scope: string) => perform(async () => {
    setProject(scope);
    setCatalog(undefined);
    setCompleted(false);
    setProof('');
    const response = await command('lifecycle', { area: 'images', action: 'projects' });
    if (Array.isArray(response.projects)) {
      setProjects(Array.from(new Set([scope, source, ...response.projects]
        .filter((name): name is string => typeof name === 'string' && absolute(name)))));
    }
    await apply('list', {}, scope);
  });
  const checkKey = () => perform(async () => {
    setProof('');
    setCompleted(false);
    const data = await command('lifecycle', { area: 'images', action: 'check_key', project, file: key, target: backup });
    if (typeof data.key_proof !== 'string' || !data.key_proof) throw new Error('image_key');
    setProof(data.key_proof);
  });
  const select = (id: string) => { review(undefined); setSelected(id); };
  const entry = catalog?.images.find(item => item.id === selected);
  const picker = { ...props, run: perform };
  return <section className="section life">
    <h3>{l('Catalogue et récupération', 'Catalog and recovery')}</h3>
    <p>{l('Sans clone, utilisez le catalogue indépendant pour enregistrer un export ou restaurer une sauvegarde.',
      'Without a clone, use the independent catalog to register an export or restore a backup.')}</p>
    <BackupGuide language={language} />
    <label className="field">{l('Catalogue d’images', 'Image catalog')}
      <select value={project} onChange={event => refresh(event.target.value)}>
        <option value="">{l('Indépendant du projet', 'Independent of a project')}</option>
        {projects.map(path => <option key={path} value={path}>{path}</option>)}
      </select>
    </label>
    <button className="secondary" onClick={() => refresh(project)}>{l('Charger les catalogues', 'Load catalogs')}</button>
    {issue}
    {completed && !issue && <p className="success-panel" role="status">{l('Action terminée', 'Action completed')}
      {catalog?.result && <code className="path">{catalog.result}</code>}</p>}
    {catalog && <>
      {!catalog.images.length && <p>{l('Aucune image enregistrée. Ajoutez un export ci-dessous.', 'No images recorded. Add an export below.')}</p>}
      {!!catalog.images.length && <label className="field">{l('Version à examiner', 'Version to review')}
        <select value={selected} onChange={event => select(event.target.value)}>
          {catalog.images.map(item => <option key={item.id} value={item.id}>
            {item.favorite ? '★ ' : ''}{item.label || item.profile} · {item.revision.slice(0, 12)} · {new Date(item.date * 1000).toLocaleString(language)}
            {item.fallback ? l(' · Secours', ' · Fallback') : ''}{item.hardware ? l(' · Testée', ' · Tested') : ''}
          </option>)}
        </select>
      </label>}
      {entry && <ImageDetails key={generation + entry.id} {...picker} entry={entry} project={project} submit={submit}
        archive={archive} review={review} open={file => { review(undefined); open(file); }} />}
      <Summary catalog={catalog} language={language} select={select} />
      <Retention key={generation} language={language} catalog={catalog} project={project} submit={submit} />
    </>}
    <details className="nf-card">
      <summary>{l('Enregistrer une image existante', 'Register an existing image')}</summary>
      {catalog?.discovered?.map(record => <div key={record.file}>
        <code className="path">{record.file}</code>
        <button className="secondary" onClick={() => submit('register', { file: record.file })}>
          {l('Enregistrer', 'Register')} · {record.profile} · {record.revision.slice(0, 12)}
        </button>
      </div>)}
      <PathSelector {...picker} kind="file" value={file} onChange={setFile}
        label={l('Image .img, .iso ou manifeste JSON', '.img, .iso image or JSON manifest')} />
      <button className="primary" disabled={!absolute(file)} onClick={() => submit('register', { file })}>
        {l('Enregistrer cet export', 'Register export')}
      </button>
    </details>
    <details className="nf-card">
      <summary>{l('Restaurer une image exacte ou sa clé', 'Restore an exact image or its key')}</summary>
      <PathSelector {...picker} kind="file" label={l('Sauvegarde chiffrée .nfi', 'Encrypted .nfi backup')}
        value={backup} onChange={path => { setBackup(path); setProof(''); }} />
      <PathSelector {...picker} label={l('Dossier de restauration', 'Recovery folder')} value={destination} onChange={setDestination} />
      <button className="primary" disabled={!absolute(backup) || !absolute(destination)}
        onClick={() => submit('restore', { file: backup, destination })}>
        {l('Restaurer l’image et le manifeste', 'Restore image and manifest')}
      </button>
      <p>{l('Après une réinstallation, vérifiez une copie privée de cache.agekey avec cette sauvegarde. NixFlash ne remplace jamais une clé existante.',
        'After reinstalling, check a private copy of cache.agekey against this backup. NixFlash never replaces an existing key.')}</p>
      <PathSelector {...picker} kind="file" label={l('Clé de secours .agekey', 'Recovery key .agekey')}
        value={key} onChange={path => { setKey(path); setProof(''); }} />
      <button className="secondary" disabled={!absolute(key) || !absolute(backup)} onClick={checkKey}>
        {l('Vérifier la clé avec le fichier .nfi', 'Check key against .nfi')}
      </button>
      {proof && <Confirmation language={language} title={l('Installer la clé vérifiée', 'Install verified key')}
        explanation={l('Cette clé sera installée dans votre compte local. Conservez une copie de secours séparée.',
          'This key will be installed in your local account. Retain a separate backup.')}
        confirm={() => submit('restore_key', { file: key, target: backup, confirm: proof })} dismiss={() => setProof('')} />}
    </details>
  </section>;
}
