import { fireEvent, render, screen } from '@testing-library/react';
import App from './App';
import { DemoService } from './services/demo';

describe('NixFlash UX', () => {
  it('defaults to French and switches to English', () => {
    render(<App service={new DemoService()} />);
    expect(screen.getByText('Construire. Vérifier. Flasher en confiance.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'English' }));
    expect(screen.getByText('Build. Verify. Flash with confidence.')).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('en');
    expect(screen.getByText('Synthetic demo — no real writes', { exact: false })).toBeVisible();
  });

  it('does not authorize profiles without explicit consent', async () => {
    render(<App service={new DemoService()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Inspecter le projet' }));
    await screen.findByText(/0123456789ab/);
    expect(screen.getByRole('button', { name: 'Profils compatibles' })).toBeDisabled();
  });

  it('keeps every device unselected and explains protection without color', async () => {
    const service = Object.assign(new DemoService(), { buildStatus: vi.fn() });
    render(<App service={service} />);
    fireEvent.click(screen.getByRole('button', { name: 'Inspecter le projet' }));
    await screen.findByText(/0123456789ab/);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Profils compatibles' }));
    fireEvent.click(await screen.findByRole('button', { name: /Continuer/ }));
    const profile = await screen.findByRole('button', { name: /Raspberry Pi 5 — HDMI/ });
    const touch = screen.getByRole('button', { name: /Raspberry Pi 5 — TFT/ });
    expect(profile).toHaveTextContent('Simulation d’une carte SD pour écran externe');
    expect(touch).toHaveTextContent('Simulation d’une carte SD pour écran tactile');
    fireEvent.click(screen.getByRole('button', { name: 'English' }));
    expect(profile).toHaveTextContent('Simulated SD card for an external display');
    expect(touch).toHaveTextContent('Simulated SD card for a touchscreen');
    fireEvent.click(screen.getByRole('button', { name: 'Français' }));
    fireEvent.click(profile);
    fireEvent.click(screen.getByRole('button', { name: /Continuer/ }));
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Construire et exporter' }));
    await screen.findByText(/a{64}/);
    expect(service.buildStatus).not.toHaveBeenCalled();
    expect(screen.queryByText('Caches du projet')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Continuer/ }));
    await screen.findAllByText('NixFlash Virtual USB');
    const radios = screen.getAllByRole('radio');
    expect(radios.every(radio => !(radio as HTMLInputElement).checked)).toBe(true);
    expect(screen.getAllByText(/Protégé/).length).toBeGreaterThan(0);
    expect(screen.getByText('Sélectionnez explicitement un support virtuel.')).toBeInTheDocument();
  });

  it('invalidates confirmation when the virtual device changes', async () => {
    const service = new DemoService();
    const manifest = await service.buildAndExport('/demo', 'pi5-hdmi', true);
    const inventory = await service.listDevices();
    const plan = await service.createWritePlan('virtual-a', manifest);
    const phrase = 'EFFACER ' + plan.plan_id;
    await service.confirmPlan(plan, phrase);
    service.simulateSwap();
    const changed = await service.listDevices();
    expect(changed.generation).toBeGreaterThan(inventory.generation);
    await expect(service.flashVirtual(plan, phrase)).rejects.toThrow('confirmation_expired');
  });

  it('never claims a real reboot in the installer demo', async () => {
    const service = new DemoService();
    const manifest = await service.buildAndExport('/demo', 'pc-uefi-installer', true);
    const bundle = await service.createOfflineBundle(manifest);
    const plan = await service.createWritePlan('virtual-b', manifest);
    const flashPhrase = 'EFFACER ' + plan.plan_id;
    const installPhrase = 'INSTALLER virtual-b ' + plan.plan_id;
    const report = await service.installVirtual(bundle, 'virtual-b', 'boot-key', flashPhrase, installPhrase, plan);
    expect(report.read_back).toBe(true);
    expect(report.reboot_observed).toBe(false);
    expect(report.simulation).toBe(true);
  });
});
