import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StoragePanel } from './Storage';
import type { DesktopCommand } from './services/desktop';

const id = 'a'.repeat(64);
const state = {
  repository_id: id, authority: true, queue: {}, snapshots: [id], pending: null,
  replicas: [{ id, path: '/test/replica', state: 'verified_local', verified_at: 20 }],
};

it('labels folder-only evidence and requires a fresh preview and typed confirmation', async () => {
  const command = vi.fn(async (_: string, args: Record<string, unknown>) => {
    if (args.action === 'plan') return { ...state, plan: {
      snapshot: id, remaining: 0, source_files: 1, source_bytes: 82, last_source_copy: true, proof: 'proof', nar_bytes: 90, compressed: 42, objects: [],
    }};
    return state;
  });
  render(<StoragePanel language="en" repository="/test/source" busy={false}
    run={op => op()} command={command as unknown as DesktopCommand} />);
  fireEvent.click(screen.getByText('Refresh destinations'));
  expect(await screen.findByText(/Copy read back in this folder/)).toBeInTheDocument();
  expect(screen.getByText(/does not confirm cloud delivery/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Snapshot ID'), { target: { value: id } });
  fireEvent.click(screen.getByText('Preview removal'));
  const button = await screen.findByText('Quarantine for seven days');
  expect(screen.getByText(/Last known copy of these sources/)).toBeInTheDocument();
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/first twelve/), { target: { value: id.slice(0, 12) } });
  fireEvent.click(button);
  await waitFor(() => expect(button).not.toBeInTheDocument());
  expect(command).toHaveBeenLastCalledWith('lifecycle', expect.objectContaining({
    action: 'queue', confirm: id, snapshot: id, proof: 'proof',
  }));
});

it('does not offer deletion on a synced or reinstalled repository', async () => {
  const command = vi.fn(async () => ({ ...state, authority: false }));
  render(<StoragePanel language="fr" repository="/test/sync" busy={false}
    run={op => op()} command={command as unknown as DesktopCommand} />);
  fireEvent.click(screen.getByText('Actualiser les destinations'));
  expect(await screen.findByText(/Purge bloquée/)).toBeInTheDocument();
  expect(screen.queryByText('Simuler le retrait')).not.toBeInTheDocument();
});
