import { useEffect, useState } from 'react';
import { type Language, translate } from './i18n';
import type { Preferences, Recent, Theme } from './preferences';
import type { BuildRequest, Check, DesktopCommand, Forecast, Job } from './services/desktop';

export const local = (language: Language) =>
  (fr: string, en: string) => language === 'fr' ? fr : en;

export function size(bytes: number | null | undefined, language: Language) {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return translate(language, 'unknown');
  const units = language === 'fr' ? ['o', 'Kio', 'Mio', 'Gio', 'Tio'] : ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const exponent = Math.min(4, Math.floor(Math.log2(Math.max(1, bytes)) / 10));
  return (bytes / (1024 ** exponent)).toLocaleString(language, { maximumFractionDigits: 2 }) + ' ' + units[exponent];
}

export function PreferencesPanel({ prefs }: { prefs: Preferences }) {
  const { language, locale, theme, chooseLocale, chooseTheme } = prefs;
  const l = local(language);
  return <section className="section">
    <h2>{l('Paramètres', 'Settings')}</h2>
    <div className="nf-card">
      <label className="field">{l('Langue de l’application', 'App language')}
        <select value={locale} onChange={event => chooseLocale(event.target.value as typeof locale)}>
          <option value="system">{l('Suivre le système', 'Follow system')}</option>
          <option lang="fr" value="fr">Français</option><option lang="en" value="en">English</option>
        </select>
      </label>
      <p>{l('Si la langue du système est inconnue, NixFlash utilise l’anglais.', 'NixFlash uses English when the system language is unsupported.')}</p>
      <label className="field">{l('Apparence', 'Appearance')}
        <select value={theme} onChange={event => chooseTheme(event.target.value as Theme)}>
          <option value="system">{l('Suivre le système', 'Follow system')}</option>
          <option value="light">{l('Clair', 'Light')}</option>
          <option value="dark">{l('Sombre', 'Dark')}</option>
        </select>
      </label>
    </div>
    <h3>{l('Données locales', 'Local data')}</h3>
    <p>{l('Les dossiers récents restent dans cette session utilisateur. Les retirer laisse les fichiers, le journal des opérations et les protections intacts.',
      'Recent folders stay in this user account. Removing them keeps files, operation history and protections intact.')}</p>
    <button className="secondary" disabled={!prefs.recents.length} onClick={() => prefs.updateRecents([])}>
      {l('Oublier tous les projets', 'Forget all projects')}
    </button>
  </section>;
}

export function Recents({ prefs, reopen, relocate }: {
  prefs: Preferences; reopen(path: string): void; relocate(entry: Recent): void;
}) {
  const { language, recents, updateRecents } = prefs;
  const l = local(language);
  return <section className="recents">
    <div className="build-row">
      <h3>{l('Projets récents', 'Recent projects')}</h3>
      {!!recents.length && <button className="text-button" onClick={() => updateRecents([])}>
        {l('Effacer la liste', 'Clear list')}
      </button>}
    </div>
    {recents.length === 0 && <p className="subtle">
      {l('Les projets inspectés apparaîtront ici. Chaque réouverture contrôle à nouveau les fichiers.',
        'Inspected projects will appear here. Each reopen checks the files again.')}
    </p>}
    <div className="nf-tiles">
      {recents.map((entry, i) => <article className="nf-card" key={entry.path}>
        <button className="recent-open" onClick={() => reopen(entry.path)}>
          <strong>{entry.name}</strong>
          <code>{entry.path}</code>
          <span>{i === 0 ? l('Rouvrir le dernier projet', 'Reopen last project') : l('Rouvrir', 'Reopen')} →</span>
        </button>
        <div className="build-row">
          <button className="text-button" onClick={() => relocate(entry)}>{l('Relocaliser', 'Locate')}</button>
          <button className="text-button" onClick={() => updateRecents(recents.filter(r => r.path !== entry.path))}>
            {l('Oublier', 'Forget')}
          </button>
        </div>
      </article>)}
    </div>
  </section>;
}

export function HistoricalDuration({ jobs, request, language }: {
  jobs: Job[]; request: BuildRequest; language: Language;
}) {
  const l = local(language);
  // The final monitor sample precedes optional archival. A missing sample
  // or phase transition is not evidence of a zero-second build.
  // The temporary power hold may already be released in the final sample.
  // Successful runs acquired the requested mode before the build began.
  const durations = jobs.flatMap(job => {
    const status = job.status;
    if (job.state !== 'succeeded' || job.error || !status
      || job.path !== request.path || job.profile !== request.profile || job.lock_sha256 !== request.lock_sha256
      || job.incremental !== request.incremental || status.eco_requested !== request.eco
      || !Number.isSafeInteger(status.elapsed_secs) || status.elapsed_secs <= 0) return [];
    return [status.elapsed_secs];
  }).sort((a, b) => a - b);
  const count = durations.length;
  if (count < 3) return <p className="subtle">
    {l('Estimation de durée disponible après trois constructions comparables réussies.',
      'A duration estimate needs three comparable successful builds.')}
  </p>;
  const middle = Math.floor(count / 2);
  const seconds = count % 2 ? durations[middle] : Math.round((durations[middle - 1] + durations[middle]) / 2);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const duration = [hours && hours + ' h', minutes && minutes + ' min', seconds % 60 && seconds % 60 + ' s']
    .filter(Boolean).join(' ');
  return <div role="status">
    <strong>{l('Durée médiane observée', 'Median historical duration')} · <time dateTime={'PT' + seconds + 'S'}>{duration}</time></strong>
    <p>{count.toLocaleString(language)} {l('constructions comparables réussies, hors archivage. Estimation sans garantie. Le cache et la charge de la machine peuvent varier.',
      'comparable successful builds, excluding archival. This estimate is not guaranteed. Cache availability and system load may change.')}</p>
  </div>;
}

export function ForecastPanel({ forecast, language, installer, incremental }: {
  forecast: Forecast; language: Language; installer: boolean; incremental: boolean;
}) {
  const l = local(language);
  const number = (n: number | null) => n?.toLocaleString(language) ?? l('Inconnu', 'Unknown');
  return <section className="nf-card" role="status">
    <h3>{installer ? l('Prévision Nix pour l’ISO', 'Nix forecast for the ISO')
      : incremental ? l('Prévision Nix pour le système et l’image', 'Nix forecast for the system and image')
      : l('Prévision Nix pour l’image', 'Nix forecast for the image')}</h3>
    <dl>
      {incremental && !installer && <div><dt>{l('Sorties déjà présentes sur deux', 'Local outputs out of two')}</dt><dd>{number(forecast.local_outputs_of_two)}</dd></div>}
      <div><dt>{l('Dérivations à construire', 'Derivations to build')}</dt><dd>{number(forecast.derivations_to_build)}</dd></div>
      <div><dt>{l('Chemins à télécharger', 'Store paths to fetch')}</dt><dd>{number(forecast.paths_to_fetch)}</dd></div>
      <div><dt>{l('Volume à télécharger', 'Download size')}</dt><dd>{size(forecast.download_bytes, language)}</dd></div>
    </dl>
    <p>{l('Cette estimation peut changer. Le volume à télécharger ne mesure ni la place nécessaire ni la durée.',
      'This estimate may change. Download size does not measure disk requirements or duration.')}</p>
  </section>;
}

export function Prerequisites({ command, path, language }: {
  command: DesktopCommand; path?: string; language: Language;
}) {
  const [checks, setChecks] = useState<Check[]>();
  const [reload, setReload] = useState(0);
  const l = local(language);
  useEffect(() => {
    let disposed = false;
    setChecks(undefined);
    void command('diagnostics', path ? { path } : {}).then(data => {
      if (!disposed) setChecks(Array.isArray(data) ? data : []);
    }).catch(() => { if (!disposed) setChecks([]); });
    return () => { disposed = true; };
  }, [command, path, reload]);
  const labels: Record<string, string> = {
    nix: 'Nix', git: 'Git', flakes: 'Flakes', host: l('Architecture du poste', 'Host architecture'),
    arm64: 'ARM64', builders: l('Constructeurs Nix', 'Nix builders'), emulation: l('Émulation', 'Emulation'),
    restic: l('Instantanés Restic', 'Restic snapshots'), python: 'Python 3',
    zstd: 'Zstandard', age: l('Chiffrement age', 'age encryption'), notifications: 'Notifications',
    disk: l('Espace libre à destination', 'Free space at destination'), imager: 'Raspberry Pi Imager', permissions: l('Droits d’accès', 'Permissions'),
    eco: l('Mode éco', 'Power saver'),
  };
  const levels = {
    ok: l('Disponible', 'Available'), optional: l('Facultatif', 'Optional'),
    blocked: l('Bloquant', 'Required'), unknown: l('Non confirmé', 'Unconfirmed'),
  };
  const blocked = checks?.filter(row => row.level === 'blocked');
  return <details className="nf-card checks" open={!!blocked?.length}>
    <summary>{l('Prérequis', 'Prerequisites')} · {!checks ? l('Vérification…', 'Checking…')
      : !checks.length ? l('Diagnostic indisponible', 'Diagnostics unavailable')
      : blocked?.length ? l('À corriger', 'Needs attention')
      : l('Voir le diagnostic', 'View checks')}</summary>
    <p>{l('Destination contrôlée', 'Checked destination')} · <code>{path ?? l('Dossier personnel', 'Home folder')}</code></p>
    <dl>{checks?.map(({ id, level, value }) =>
      <div key={id}><dt>{labels[id] ?? id}</dt><dd>
        <strong className={'level-' + level}>{levels[level]}</strong>
        {value != null && <code>{' · '}{id === 'disk' ? size(/^\d+$/.test(value) ? Number(value) : null, language) : value}</code>}
      </dd></div>)}</dl>
    <p>{l('Vérifiez que Nix prend en charge les flakes et que ce dossier est accessible. Pour ARM64 sur PC, un constructeur compatible ou une émulation peut être nécessaire. Imager sert uniquement à préparer la carte.',
      'Check that Nix supports flakes and that this folder is accessible. ARM64 on a PC may require a compatible builder or emulation. Imager is only needed to prepare the card.')}</p>
    <button className="secondary" disabled={!checks} onClick={() => setReload(value => value + 1)}>
      {l('Vérifier à nouveau', 'Check again')}
    </button>
  </details>;
}

export function Help({ language }: { language: Language }) {
  const l = local(language);
  const terms = [
    ['NixOS', l('Un système Linux décrit par des fichiers de configuration.', 'A Linux system described by configuration files.')],
    ['Image', l('Un fichier contenant le système à copier sur le support. Son empreinte permet de détecter une modification.',
      'A file containing the system to copy to media. Its digest helps detect changes.')],
    ['Flake', l('Le fichier flake.nix définit les sources et les résultats du projet. Son évaluation exécute du code. Vérifiez la provenance du projet.',
      'The flake.nix file defines project inputs and outputs. Evaluation runs code. Check who supplied the project.')],
    [l('Verrou', 'Lock'), l('Le fichier flake.lock fixe les versions des dépendances. Une nouvelle empreinte demande une nouvelle vérification.',
      'The flake.lock file pins dependency versions. A new digest calls for a new review.')],
    [l('Profil', 'Profile'), l('Le fichier nixflash.toml de la révision Git sélectionnée définit les profils proposés. Vérifiez la machine et son architecture avant la construction.',
      'The selected Git revision’s nixflash.toml defines the available profiles. Check the machine and architecture before building.')],
    [l('Dérivation', 'Derivation'), l('Une recette que Nix peut construire ou dont il peut télécharger le résultat.',
      'A recipe that Nix may build or fetch the result of.')],
    ['Cache', l('L’ensemble des composants que Nix peut réutiliser. Plusieurs versions peuvent employer le même composant.',
      'The components Nix can reuse. Multiple versions can use the same component.')],
    [l('Construction incrémentale', 'Incremental build'), l('Nix réutilise les résultats disponibles et reconstruit ce qui manque. Une compilation interrompue peut repartir du début.',
      'Nix reuses available results and rebuilds what is missing. An interrupted compilation may restart from the beginning.')],
    [l('Protection', 'Protection'), l('Un lien empêche le nettoyage de Nix de retirer les composants du système. Le retirer ne libère pas forcément d’espace.',
      'A link keeps the system components safe from Nix garbage collection. Removing it may not free space.')],
    ['Archive', l('Une sauvegarde compressée et chiffrée des composants. Conservez une copie sécurisée de la clé privée séparément.',
      'A compressed and encrypted component backup. Keep a secure copy of the private key separately.')],
    [l('Conservation', 'Retention'), l('Les règles de conservation proposent des versions à examiner. Chaque retrait exige une simulation et une confirmation explicites.',
      'Retention rules suggest versions to review. Every removal requires an explicit preview and confirmation.')],
  ];
  return <section className="section">
    <h2>{l('Aide hors ligne', 'Offline help')}</h2>
    <ol className="nf-guide">
      <li>{l('Ouvrez un clone local ou importez une branche GitHub. Consultez les profils déclarés dans nixflash.toml, la révision et le verrou avant d’autoriser l’évaluation.',
        'Open a local clone or import a GitHub branch. Check the profiles declared in nixflash.toml, the revision and the lock before allowing evaluation.')}</li>
      <li>{l('Choisissez le profil de votre machine. Consultez la prévision puis lancez la construction.',
        'Choose the profile for your machine. Preview the work, then start the build.')}</li>
      <li>{l('Pour un PC UEFI x86-64, ouvrez l’ISO construite dans Images, choisissez Préparer une clé USB et contrôlez le modèle et la capacité avant de confirmer l’effacement.',
        'For a UEFI x86-64 PC, open the built ISO in Images, choose Prepare USB drive and check the drive model and capacity before confirming erasure.')}</li>
      <li>{l('Pour une carte Raspberry Pi, retrouvez votre opération dans l’historique. Contrôlez l’image avant de l’envoyer à Imager.',
        'For Raspberry Pi, find the operation in history. Verify the image before sending it to Imager.')}</li>
      <li>{l('Choisissez et contrôlez vous-même la carte dans Imager. L’écriture efface le support. Le démarrage reste à tester sur la machine cible.',
        'Select and check the card yourself in Imager. Writing erases the medium. Boot must still be tested on the target machine.')}</li>
    </ol>
    <h3>{l('Lexique', 'Glossary')}</h3>
    {terms.map(([name, body]) => <details className="nf-card" key={name}><summary>{name}</summary><p>{body}</p></details>)}
  </section>;
}
