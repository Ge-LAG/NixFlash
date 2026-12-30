import { useState } from 'react';
import { local } from './Workbench';
import type { Language } from './i18n';
import type { DesktopCommand } from './services/desktop';

interface Props {
  command: DesktopCommand;
  language: Language;
  run(task: () => Promise<void>): Promise<void>;
  inspect(path: string): Promise<void>;
}

// The native importer independently validates every field and the fetched tree.
function repository(url: string) {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-zA-Z0-9-]{1,39})\/([a-zA-Z0-9_.-]+)\/?$/.exec(url);
  if (!match || match[1].startsWith('-') || match[1].endsWith('-')) return '';
  const name = match[2].replace(/\.git$/, '');
  return name.length <= 100 && !['.', '..', '.git'].includes(name.toLowerCase()) ? name : '';
}

export function GitHubImport({ command, language, run, inspect }: Props) {
  const l = local(language);
  const [address, setAddress] = useState('');
  const [branch, setBranch] = useState('');
  const [parent, setParent] = useState('');
  const [cloning, setCloning] = useState(false);
  const url = address.trim();
  const name = repository(url);
  const ref = branch.trim();
  const validBranch = !ref || (/^[a-zA-Z0-9_][a-zA-Z0-9._/-]{0,254}$/.test(ref)
    && !ref.includes('..') && !ref.endsWith('.') && ref !== 'HEAD' && !ref.startsWith('refs/')
    && ref.split('/').every(part => !!part && !part.startsWith('.') && !part.endsWith('.lock')));
  const ready = name && validBranch && parent.startsWith('/') && !cloning;

  const browse = () => run(async () => {
    const path = await command('picker', { kind: 'folder', title: l('Dossier parent du clone', 'Clone parent folder') });
    if (path) setParent(path);
  });
  const connect = () => run(async () => {
    if (!ready) return;
    setCloning(true);
    try {
      const path = await command('github_import', { url, branch: ref, parent });
      await inspect(path);
    } finally { setCloning(false); }
  });

  return <section className="nf-card">
    <h3>{l('Connecter un dépôt GitHub', 'Connect a GitHub repository')}</h3>
    <p>{l('Utilisez HTTPS pour un dépôt public ou SSH avec votre agent et un hôte déjà vérifié. Pour un dépôt privé déjà cloné, choisissez « Dossier local ».',
      'Use HTTPS for a public repository or SSH with your agent and a verified host. For an existing private clone, choose Local folder.')}</p>
    <label className="field">{l('Adresse du dépôt GitHub', 'GitHub repository URL')}
      <input value={address} onChange={e => setAddress(e.target.value)} spellCheck={false} autoComplete="off"
        placeholder="https://github.com/owner/repository" aria-invalid={!!url && !name} />
    </label>
    {url && !name && <p role="alert">{l('Indiquez uniquement le dépôt, sans jeton, mot de passe ou chemin de branche.',
      'Use the repository URL alone, without tokens, passwords or a branch path.')}</p>}
    <label className="field">{l('Branche facultative', 'Optional branch')}
      <input value={branch} onChange={e => setBranch(e.target.value)} spellCheck={false} autoComplete="off"
        placeholder={l('Branche par défaut du dépôt', 'Repository default branch')} aria-invalid={!validBranch} />
    </label>
    {!validBranch && <p role="alert">{l('Nom de branche non pris en charge.', 'Unsupported branch name.')}</p>}
    <div className="path-picker">
      <label className="field">{l('Dossier parent du clone', 'Clone parent folder')}
        <input value={parent} onChange={e => setParent(e.target.value)} autoComplete="off" spellCheck={false} />
      </label>
      <button className="secondary" onClick={browse}>{l('Parcourir', 'Browse')}</button>
    </div>
    {ready && <code className="path">{parent.replace(/\/+$/, '')}/{name}</code>}
    <p>{l('Cette action télécharge une branche dans un nouveau dossier et lit ses profils. Aucun dossier existant ne sera remplacé. Nix ne sera pas lancé.',
      'This downloads one branch into a new folder and reads its profiles. Existing folders are preserved. Nix will not run.')}</p>
    <button className="primary" onClick={connect} disabled={!ready}>
      {cloning ? l('Clonage en cours…', 'Cloning…') : l('Cloner et inspecter', 'Clone and inspect')}
    </button>
  </section>;
}
