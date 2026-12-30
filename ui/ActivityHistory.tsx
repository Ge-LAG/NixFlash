import { useState } from 'react';
import { local } from './Workbench';
import type { Language } from './i18n';
import type { DesktopCommand } from './services/desktop';

interface Entry {
  id: string;
  area: 'images' | 'storage' | 'vault' | 'usb';
  action: string;
  state: 'running' | 'interrupted' | 'succeeded' | 'failed';
  started: number;
  finished: number | null;
}

function valid(entry: unknown): entry is Entry {
  if (!entry || typeof entry !== 'object') return false;
  const { id, area, action, state, started, finished } = entry as Entry;
  const instant = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 8640000000000;
  return typeof id === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(id)
    && typeof action === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(action)
    && ['images', 'vault', 'storage', 'usb'].includes(area)
    && ['running', 'interrupted', 'succeeded', 'failed'].includes(state)
    && instant(started) && (finished === null || instant(finished));
}

export function ActivityHistory({ language, command }: { language: Language; command: DesktopCommand }) {
  const l = local(language);
  const [snapshot, setSnapshot] = useState<{ entries: Entry[]; read: Date }>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const areas = { usb: 'USB', images: 'Images', vault: l('Sauvegardes', 'Backups'), storage: l('Stockage', 'Storage') };
  const actions: Record<string, string> = {
    write: l('Écriture et relecture USB', 'USB write and read-back'),
    init: l('Initialisation', 'Initialize'), list: l('Inventaire', 'Inventory'), projects: l('Projets', 'Projects'),
    register: l('Enregistrement', 'Register'), update: l('Mise à jour', 'Update'), policy: l('Rétention', 'Retention'),
    policy_reset: l('Réinitialisation des règles', 'Reset rules'), backup: l('Sauvegarde', 'Backup'),
    compress: l('Compression', 'Compress'), decompress: l('Décompression', 'Decompress'),
    preview: l('Simulation', 'Preview'), apply: l('Application du plan', 'Apply plan'), copy: l('Copie', 'Copy'),
    verify: l('Vérification', 'Verify'), reindex: l('Reconstruction de l’index', 'Rebuild index'),
    stats: l('Statistiques', 'Statistics'), save: l('Instantané', 'Snapshot'), sources: l('Extraction des sources', 'Extract sources'),
    import: l('Importation', 'Import'), export: l('Exportation', 'Export'), restore: l('Restauration', 'Restore'),
    restore_admin: l('Restauration autorisée', 'Authorized restore'), check_key: l('Contrôle de la clé', 'Check key'),
    recover_key: l('Récupération de clé', 'Recover key'), restore_key: l('Restauration de clé', 'Restore key'),
    archive_preview: l('Simulation du retrait d’une archive', 'Preview archive removal'),
    archive_retire: l('Retrait d’une archive locale', 'Local archive removal'),
    estimate: l('Estimation de copie', 'Estimate copy'),
    finish_backup: l('Finalisation de la sauvegarde', 'Finish backup'),
    add: l('Ajout de destination', 'Add destination'), detach: l('Dissociation', 'Unlink'),
    plan: l('Simulation du retrait', 'Preview removal'), queue: l('Mise en quarantaine', 'Quarantine'),
    undo: l('Annulation de la quarantaine', 'Undo quarantine'), purge: l('Purge', 'Prune'), resume: l('Reprise', 'Resume'),
  };
  const labels = {
    running: l('En cours', 'Running'), interrupted: l('Interrompue', 'Interrupted'),
    succeeded: l('Terminée', 'Completed'), failed: l('Échec', 'Failed'),
  };
  const read = async () => {
    setFailed(false);
    setLoading(true);
    try {
      const { operations } = await command('lifecycle', { area: 'activity', action: 'list' });
      if (!Array.isArray(operations) || !operations.every(valid)) throw new Error();
      const entries = [...operations].sort((a, b) => b.started - a.started);
      setSnapshot({ entries, read: new Date() });
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  const time = (seconds: number) => {
    const date = new Date(seconds * 1000);
    return <time dateTime={date.toISOString()}>{date.toLocaleString(language)}</time>;
  };
  return <section className="nf-card">
    <h3>{l('Activité des images et sauvegardes', 'Image and backup activity')}</h3>
    <p>{l('Ce journal local affiche les identifiants techniques, actions, horaires et états. Les chemins et les clés restent masqués.',
      'This local log shows technical IDs, actions, times and states. It hides paths and keys.')}</p>
    <button className="secondary" disabled={loading} onClick={read}>
      {snapshot ? l('Actualiser l’activité', 'Refresh activity') : l('Consulter l’activité', 'View activity')}
    </button>
    {failed && <p className="error-banner" role="alert">{l('Lecture impossible. Les informations précédentes peuvent être périmées.',
      'Unable to read activity. Earlier information may be stale.')}</p>}
    <div role="status">
      {loading ? l('Lecture du journal…', 'Reading activity…') : snapshot && <>
        <p>{l('État à la dernière lecture', 'Status at last read')} · {snapshot.read.toLocaleString(language)}</p>
        {!snapshot.entries.length && <p>{l('Aucune opération enregistrée.', 'No operations recorded.')}</p>}
      </>}
    </div>
    {snapshot && snapshot.entries.length > 0 && <ol>
      {snapshot.entries.map(item => <li key={item.id}>
        <strong>{areas[item.area]} · {Object.prototype.hasOwnProperty.call(actions, item.action)
          ? actions[item.action] : item.action}</strong> · {labels[item.state]}
        <code className="path">{item.id}</code>
        <p>{l('Début', 'Started')} · {time(item.started)}
          {item.finished !== null && <> · {l('Fin', 'Finished')} · {time(item.finished)}</>}</p>
      </li>)}
    </ol>}
  </section>;
}
