import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { UsbWriter } from './UsbWriter';
import type { DesktopCommand, LifecycleRequest, Verified } from './services/desktop';

const sha256 = 'a'.repeat(64);
const image: Verified = {
  location: { image_path: '/out/studio.iso', manifest_path: '/out/studio.json' },
  manifest: {
    builder: 'nix', architecture: 'x86_64', profile_kind: 'installer', encoding: 'raw',
    target_attribute: 'packages.x86_64-linux.installer', profile_name: 'Studio', profile_id: 'studio',
    sha256, source_revision: 'c'.repeat(40), lock_sha256: 'd'.repeat(64), format_version: 1,
    size_bytes: 4096, nix_version: null,
  },
};
const drive = { id: 'key', node: '/dev/fiction', bytes: 8192, partitions: 1, serial_end: '0123', model: 'Demo' };
const token = 'b'.repeat(64);
const phrase = 'USB BBBBBBBB';
const result = { sha256, bytes: 4096, target: drive };

function fixture(recorded: boolean, readback: boolean) {
  const calls: LifecycleRequest[] = [];
  const execute = async (_: string, request: LifecycleRequest) => {
    calls.push(request);
    if (request.action === 'list') return { drives: [drive, { ...drive, id: 'tiny', bytes: 512 }], blocked: 2 };
    if (request.action === 'preview') return { ...result, seconds: 300, token, phrase };
    if (request.action === 'write') return { ...result, readback };
    return {};
  };
  render(<UsbWriter image={image} recorded={recorded} language="en" busy={false}
    run={async operation => operation()} command={execute as unknown as DesktopCommand} />);
  return calls;
}

const button = (name: string) => screen.getByRole('button', { name });
async function prepare() {
  fireEvent.click(button('Prepare USB drive'));
  const [key, small] = await screen.findAllByRole('radio');
  expect(key).not.toBeChecked();
  expect(small).toBeDisabled();
  fireEvent.click(key);
  fireEvent.click(button('Review selection'));
  const confirm = await screen.findByRole('button', { name: /Confirm · Erase drive/ });
  expect(confirm).toBeDisabled();
  const field = screen.getByLabelText('Enter the exact text to confirm');
  fireEvent.change(field, { target: { value: 'YES' } });
  expect(confirm).toBeDisabled();
  fireEvent.change(field, { target: { value: phrase } });
  return confirm;
}

describe('UEFI installation media', () => {
  it('requires an independent digest outside local history', () => {
    const calls = fixture(false, true);
    expect(button('Prepare USB drive')).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Export missing/), { target: { value: sha256 } });
    expect(button('Prepare USB drive')).toBeEnabled();
    expect(calls).toEqual([]);
  });

  it('forgets consent on rescan and sends only the one-use capability at write time', async () => {
    const calls = fixture(true, true);
    await prepare();
    fireEvent.click(button('Refresh drives'));
    await waitFor(() => expect(screen.queryByText(phrase)).not.toBeInTheDocument());
    await waitFor(() => expect(calls.map(c => c.action)).toEqual(['list', 'preview', 'dismiss', 'list']));
    expect(screen.queryByRole('button', { name: 'Review selection' })).not.toBeInTheDocument();
  });

  it('acknowledges verification only after read-back on the expected drive', async () => {
    const calls = fixture(true, true);
    fireEvent.click(await prepare());
    expect(await screen.findByText(/USB write and read-back verified/)).toBeInTheDocument();
    expect(calls.filter(c => c.action === 'write')).toEqual([{ area: 'usb', action: 'write', token, confirm: phrase }]);
  });

  it('never promotes an unverified receipt to success', async () => {
    fixture(true, false);
    fireEvent.click(await prepare());
    expect(await screen.findByRole('alert')).toHaveTextContent('Write may be incomplete');
    expect(screen.queryByText(/USB write and read-back verified/)).not.toBeInTheDocument();
  });
});
