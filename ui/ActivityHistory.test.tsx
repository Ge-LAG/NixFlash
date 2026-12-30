import { fireEvent, render, screen } from '@testing-library/react';
import { ActivityHistory } from './ActivityHistory';
import type { DesktopCommand } from './services/desktop';

const entry = { id: 'op-701', area: 'vault', action: 'save', started: 120, finished: null, state: 'running' };

it('reads activity only on request, translates the last reading and keeps private details hidden', async () => {
  const request = vi.fn()
    .mockResolvedValueOnce({ operations: [{ ...entry, path: '/private/fixture' }] })
    .mockResolvedValueOnce({ operations: [{ ...entry, finished: 180, state: 'succeeded' }] })
    .mockRejectedValueOnce(new Error('/private/error'));
  const command = request as unknown as DesktopCommand;
  const view = render(<ActivityHistory command={command} language="fr" />);
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Consulter l’activité' }));
  expect(await screen.findByRole('listitem')).toHaveTextContent('En cours');
  expect(request).toHaveBeenCalledWith('lifecycle', { area: 'activity', action: 'list' });
  expect(screen.getByRole('listitem')).toHaveTextContent('Instantané');
  expect(screen.getByRole('listitem')).toHaveTextContent(entry.id);
  expect(screen.getByRole('listitem')).not.toHaveTextContent('/private');
  view.rerender(<ActivityHistory command={command} language="en" />);
  expect(screen.getByRole('listitem')).toHaveTextContent('Running');
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh activity' }));
  expect(await screen.findByText(/Completed/)).toHaveTextContent('Finished');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh activity' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('may be stale');
  expect(screen.getByRole('listitem')).toHaveTextContent('Completed');
  expect(view.container).not.toHaveTextContent('/private');
});

it('does not render a malformed identifier as activity', async () => {
  const command = vi.fn().mockResolvedValue({ operations: [{ ...entry, id: '/private/file' }] });
  render(<ActivityHistory command={command as unknown as DesktopCommand} language="en" />);
  fireEvent.click(screen.getByRole('button', { name: 'View activity' }));
  await screen.findByRole('alert');
  expect(screen.queryByRole('list')).toBeNull();
});
