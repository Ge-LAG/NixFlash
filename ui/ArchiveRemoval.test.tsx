import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ImageCatalog } from './Images';
import type { DesktopCommand, LifecycleRequest } from './services/desktop';

const project = '/fixture/clone';
const id = 'a'.repeat(64);
const file = '/fixture/managed/one.nfc';
const copy = '/fixture/backup/other.nfc';
const confirm = 'RETIRE NFC 123';
const rule = { mode: 'all', count: 1 };
const policy = { raw: rule, compressed: rule, cache: rule, archive: rule, snapshot: rule, alert_bytes: 0 };
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const preview = 'Verify copy and preview removal';
const retire = 'Confirm · Remove this .nfc archive';
const summary = 'Local .nfc archive removal';

async function setup(source = project, mismatch = false) {
  const calls: LifecycleRequest[] = [];
  const execute = async (_: string, request: LifecycleRequest) => {
    calls.push(request);
    if (request.action === 'projects') return { projects: [project] };
    if (request.action === 'archive_preview') return { plan: {
      file, copy: mismatch ? '/wrong.nfc' : copy, bytes: 4096, token: 'bound', confirm,
    } };
    return {
      policy, global_policy: policy, metrics: {}, recommendations: [],
      images: [{
        id, profile: 'pi5', date: 123, revision: '1'.repeat(40), image: '/fixture/a.img',
        verification: 'valid', present: true, label: 'Fixture', favorite: false, fallback: false, hardware: false,
        protection: {}, recovery: [], backups: [],
        archives: request.action === 'archive_retire' ? [] : [file],
      }],
    };
  };
  render(<ImageCatalog source={source} command={execute as unknown as DesktopCommand} busy={false}
    run={operation => operation()} language="en" open={vi.fn()} />);
  expect(calls).toHaveLength(0);
  click('Load catalogs');
  await screen.findByText('Protections and manual cleanup');
  return calls;
}

it('requires an independent read-back and exact confirmation for one managed .nfc', async () => {
  const calls = await setup();
  fireEvent.click(screen.getByText(summary));
  change('Local archive to remove', file);
  change('Existing external .nfc copy', file);
  expect(screen.getByRole('button', { name: preview })).toBeDisabled();
  change('Existing external .nfc copy', copy);
  click(preview);
  await screen.findByText(confirm);
  expect(calls[2]).toEqual({ area: 'images', action: 'archive_preview', project, id, file, copy });
  expect(screen.getByRole('alert')).toHaveTextContent('No remote provider was verified');
  change('Enter the exact text to confirm', confirm + ' ');
  expect(screen.getByRole('button', { name: retire })).toBeDisabled();
  change('Existing external .nfc copy', '/new.nfc');
  expect(screen.queryByText(confirm)).toBeNull();
  change('Existing external .nfc copy', copy);
  click(preview);
  await screen.findByText(confirm);
  click('Check integrity');
  await waitFor(() => expect(screen.getByText(summary).parentElement).not.toHaveAttribute('open'));
  expect(screen.queryByText(confirm)).toBeNull();
  expect(calls.some(item => item.action === 'archive_retire')).toBe(false);
  fireEvent.click(screen.getByText(summary));
  change('Local archive to remove', file);
  change('Existing external .nfc copy', copy);
  click(preview);
  await screen.findByText(confirm);
  change('Enter the exact text to confirm', confirm);
  click(retire);
  await waitFor(() => expect(screen.queryByText(summary)).toBeNull());
  expect(calls.filter(item => item.action === 'archive_retire')).toEqual([
    { area: 'images', action: 'archive_retire', project, id, file, copy, confirm, token: 'bound' },
  ]);
});

it('refuses a preview for another copy and omits removal in a detached catalog', async () => {
  await setup(project, true);
  fireEvent.click(screen.getByText(summary));
  change('Local archive to remove', file);
  change('Existing external .nfc copy', copy);
  click(preview);
  await screen.findByRole('alert');
  expect(screen.queryByText(confirm)).toBeNull();
  change('Image catalog', '');
  await screen.findByText('Protections and manual cleanup');
  expect(screen.queryByText(summary)).toBeNull();
});
