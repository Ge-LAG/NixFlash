import { useState } from 'react';
import { type Language, translate } from './i18n';
import type { DesktopCommand } from './services/desktop';
import { local, size } from './Workbench';
import './Lifecycle.css';

export interface LifecycleProps {
  language: Language;
  command: DesktopCommand;
  busy: boolean;
  run(operation: () => Promise<void>): Promise<void>;
}

export function absolute(path: string) {
  return path.startsWith('/') && !/[\x00-\x1f]/.test(path);
}

export function PathSelector({ label, kind = 'folder', value, onChange, command, run, language }: {
  label: string;
  kind?: 'folder' | 'file';
  value: string;
  onChange(path: string): void;
} & LifecycleProps) {
  const l = local(language);
  const title = kind === 'file' ? l('Choisir un fichier', 'Choose file') : l('Choisir un dossier', 'Choose folder');
  const pick = () => run(async () => {
    const path = await command('picker', { kind, title: label });
    if (path) onChange(path);
  });
  return <div className="path-picker">
    <label className="field">{label}
      <input value={value} onChange={event => onChange(event.target.value)} autoComplete="off"
        spellCheck={false} aria-invalid={!!value && !absolute(value)} />
    </label>
    <button className="secondary" onClick={pick} aria-label={title + ' · ' + label}>{title}</button>
  </div>;
}

export function quantity(bytes: number | null | undefined, language: Language) {
  if (bytes == null || !Number.isSafeInteger(bytes) || bytes < 0) return translate(language, 'unknown');
  const formatted = size(bytes, language);
  return bytes < 1024 ? formatted
    : formatted + ' (' + bytes.toLocaleString(language) + ' ' + translate(language, 'bytes') + ')';
}

export function UsageTable({ caption, rows, language }: {
  caption: string; language: Language; rows: [string, number | null | undefined][];
}) {
  const max = rows.reduce((largest, [, n]) => Math.max(largest, n ?? 0), 0);
  const l = local(language);
  return <table className="life-chart">
    <caption>{caption}</caption>
    <thead><tr><th scope="col">{l('Mesure', 'Measure')}</th>
      <th scope="col">{l('Taille', 'Size')}</th></tr></thead>
    <tbody>{rows.map(([name, value]) => <tr key={name}>
      <th scope="row">{name}</th>
      <td>{quantity(value, language)}
        {max > 0 && value != null && value >= 0 &&
          <span className="life-track" aria-hidden="true"><span style={{ width: (100 * value / max) + '%' }} /></span>}
      </td>
    </tr>)}</tbody>
  </table>;
}

export function Confirmation({ language, title, explanation, phrase, confirm, dismiss }: {
  language: Language; title: string; explanation: string; phrase?: string;
  confirm(): void; dismiss(): void;
}) {
  const [typed, setTyped] = useState('');
  const l = local(language);
  return <section className="confirmation-panel">
    <h3>{title}</h3>
    <p>{explanation}</p>
    {phrase !== undefined && <>
      <code className="path">{phrase}</code>
      <label className="field">{l('Recopiez le texte exact pour confirmer', 'Enter the exact text to confirm')}
        <input autoComplete="off" spellCheck={false} value={typed} onChange={event => setTyped(event.target.value)} />
      </label>
    </>}
    <button className="secondary" onClick={dismiss}>{l('Annuler', 'Cancel')}</button>
    <button className="danger" disabled={phrase !== undefined && (!phrase || phrase !== typed)} onClick={confirm}>
      {l('Confirmer', 'Confirm')} · {title}
    </button>
  </section>;
}

export function BackupGuide({ language }: { language: Language }) {
  const l = local(language);
  const descriptions = [
    [l('Image brute ou compressée', 'Raw or compressed image'),
      l('Une image .img ou .iso contient les données du support. Une copie .zst réduit sa taille et doit être décompressée avant utilisation.',
        'An .img or .iso contains the media data. A .zst copy reduces its size and must be decompressed before use.')],
    [l('Manifeste', 'Manifest'),
      l('Le fichier JSON décrit la version et son empreinte. Seul, il ne contient aucune image.',
        'The JSON file describes the version and its digest. By itself it contains no image.')],
    [l('Sauvegarde exacte', 'Exact image backup'),
      l('Une sauvegarde .nfi conserve l’image et ses métadonnées. Vérifiez la restauration et son empreinte avant de retirer l’original.',
        'An .nfi backup stores the image and metadata. Verify restoration and the digest before removing the original.')],
    [l('Protection Nix', 'Nix protection'),
      l('Une racine de conservation garde des composants dans le magasin local. Elle ne les protège pas contre une panne du disque.',
        'A garbage collection root keeps components in the local store. It cannot protect against drive failure.')],
    [l('Archive autonome de composants', 'Standalone component archive'),
      l('Une archive .nfc chiffrée permet de restaurer les composants avec la clé adaptée. Gardez cette clé séparément.',
        'An encrypted .nfc archive restores components with the matching key. Keep this key separately.')],
    [l('Instantané dédupliqué', 'Deduplicated snapshot'),
      l('Les instantanés partagent les composants NAR du dépôt de sauvegarde. Conservez l’intégralité du dépôt et sauvegardez sa clé séparément.',
        'Snapshots share NAR components in a backup repository. Keep the entire repository and back up its key separately.')],
    [l('Sources Git', 'Git sources'),
      l('Les fichiers du projet et le verrou permettent de demander une reconstruction. Seule une copie vérifiée de l’image garantit la récupération exacte des octets.',
        'Project files and the lock let you request a rebuild. Only a verified image copy guarantees recovery of the exact bytes.')],
    ['Btrfs', l('Des fichiers, instantanés ou sous-volumes peuvent partager des blocs. Une taille logique et un gain estimé ne prédisent pas l’espace physique libéré.',
      'Files, snapshots and subvolumes can share blocks. Logical size and estimated savings do not predict the physical space released.')],
  ];
  return <details className="nf-card">
    <summary>{l('Que faut-il sauvegarder ?', 'What should I back up?')}</summary>
    <dl>{descriptions.map(([name, description]) => <div key={name}><dt>{name}</dt><dd>{description}</dd></div>)}</dl>
  </details>;
}

const errors = {
  usb_service: ['UDisks2 est indisponible. Utilisez le paquet NixFlash installé dans une session de bureau.',
    'UDisks2 is unavailable. Use the installed NixFlash package in a desktop session.'],
  usb_authorization: ['Accès exclusif refusé. Vérifiez la demande système, démontez les volumes et recommencez.',
    'Exclusive access denied. Check system authorization, unmount the volumes and retry.'],
  usb_changed: ['L’image ou la clé a changé. Recommencez le contrôle.', 'Image or drive changed. Review the selection again.'],
  usb_device: ['Clé indisponible, occupée ou remplacée. Actualisez la liste.', 'Drive unavailable, busy or replaced. Refresh the list.'],
  usb_image: ['ISO UEFI ou manifeste non conforme. Vérifiez la construction.', 'Invalid UEFI ISO or manifest. Check the build.'],
  usb_capacity: ['Clé trop petite pour cette ISO.', 'Drive too small for this ISO.'],
  usb_trust: ['Historique absent. Vérifiez le SHA-256 avec une source indépendante.',
    'History missing. Check the SHA-256 with an independent source.'],
  usb_expired: ['Confirmation expirée ou déjà utilisée. Préparez une nouvelle sélection.',
    'Confirmation expired or already used. Prepare a new selection.'],
  usb_confirmation: ['Confirmation incorrecte. Recommencez le contrôle.', 'Incorrect confirmation. Review again.'],
  usb_incomplete: ['Écriture potentiellement incomplète. Ne démarrez pas sur cette clé. Vérifiez le support et recommencez.',
    'Write may be incomplete. Do not boot from this drive. Check the drive and start again.'],
  usb_readback: ['Échec de la relecture. Ne démarrez pas sur cette clé. Vérifiez ou remplacez le support.',
    'Read-back failed. Do not boot from this drive. Check or replace it.'],
  storage_pending: ['Nettoyage interrompu. Consultez Destinations et entretien avant de poursuivre.',
    'Cleanup interrupted. Review Destinations and maintenance before continuing.'],
  storage_incomplete: ['Inventaire incomplet ou modifié. Vérifiez le dépôt et les copies disponibles.',
    'Incomplete or changed inventory. Check the repository and available copies.'],
  tool: ['Restic est indisponible. Vérifiez le paquet installé.', 'Restic is unavailable. Check your installation.'],
  corrupt: ['Le dépôt ou un composant est illisible. Ne purgez rien. Vérifiez une autre copie.', 'Repository or component unreadable. Do not prune. Check another copy.'],
  source: ['Le projet, la révision ou les fichiers sources ne correspondent pas aux données attendues.', 'Project, revision or source files do not match the expected data.'],
  version: ['Format de sauvegarde ou version de Restic incompatible.', 'Incompatible backup format or Restic version.'],
  input: ['Vérifiez la sélection, les permissions et le dossier de destination.', 'Check your selection, permissions and destination folder.'],
  external: ['Copie externe non confirmée. Reconnectez le support, vérifiez l’espace disponible et contrôlez tout fichier partiel avant de réessayer.',
    'External copy unconfirmed. Reconnect storage, check available space and inspect partial files before retrying.'],
  missing: ['Fichier introuvable. Reconnectez la destination ou sélectionnez une autre copie.',
    'File missing. Reconnect the destination or choose another copy.'],
  invalid: ['Données incompatibles ou modifiées. Revérifiez le fichier et sa provenance.',
    'Incompatible or changed data. Recheck the file and its source.'],
  key: ['Clé indisponible ou différente. Vérifiez la clé de secours et ses permissions privées.',
    'Key missing or different. Check the recovery key and its private permissions.'],
  policy: ['Vérifiez les limites de rétention.', 'Check the retention limits.'],
  space: ['Espace libre insuffisant à destination.', 'Insufficient space at the destination.'],
  exists: ['La destination existe déjà. Aucun remplacement demandé.', 'Destination already exists. No replacement requested.'],
  protected: ['Protection active. Contrôlez les autres protections et les sauvegardes avant de réessayer.',
    'An active protection blocks this action. Check the other protections and backups first.'],
  confirmation: ['Confirmation expirée ou différente. Recommencez la vérification.',
    'Confirmation expired or changed. Repeat verification.'],
  busy: ['Une opération incompatible est en cours. Consultez l’historique puis réessayez.',
    'Another operation is running. Check history and retry.'],
  backup: ['Copie de secours indisponible ou non vérifiée. Vérifiez la sauvegarde avant de continuer.',
    'Backup missing or unverified. Check the backup before proceeding.'],
  unavailable: ['Action impossible. Vérifiez les prérequis, le dossier et la clé de sauvegarde. Aucun succès confirmé.',
    'Action unavailable. Check prerequisites, folder and backup key. Success has not been confirmed.'],
} as const;

// Only a public, fixed category reaches the screen. Raw helper output can contain private paths.
export function useLifecycle({ command, run, language }: LifecycleProps) {
  const [failure, setFailure] = useState<keyof typeof errors>();
  const perform: LifecycleProps['run'] = operation => run(async () => {
    setFailure(undefined);
    try { await operation(); }
    catch (cause) {
      const raw = cause instanceof Error ? cause.message : cause;
      const code = typeof raw === 'string' ? raw.replace(/^(image|vault)_/, '') : '';
      if (code === 'no_space') setFailure('space');
      else if (code === 'proof' || code === 'changed') setFailure('invalid');
      else if (Object.prototype.hasOwnProperty.call(errors, code)) setFailure(code as keyof typeof errors);
      else setFailure('unavailable');
    }
  });
  const issue = failure && <p className="error-banner" role="alert">{errors[failure][language === 'fr' ? 0 : 1]}</p>;
  return { perform, command, issue };
}
